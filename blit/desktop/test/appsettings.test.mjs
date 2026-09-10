/** An app's settings: declared once, drawn from the declaration, kept where they belong.
 *
 * The page is drawn from a schema it did not write, and the main process
 * checks what comes back against the same schema, so the interesting cases
 * are at the seams: a secret must reach the key file and never the page, a
 * plain value must reach `apps.json` and a running process, a wrong type
 * must be refused with the field's own name, and an app still missing what
 * it declared required must say so — to the settings page, to the chat sheet,
 * and to whoever tries to start a chat with it anyway.
 *
 *     node --test test/appsettings.test.mjs
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { installStandardApps } from "@umwelt/apps/index.ts";
import { registerApps, Type } from "@umwelt/core/app.ts";
import { appsFile, blitStore, keysFile, loadKeys } from "../../src/store.ts";
import { appSettings, setAppSettings, verifyAppSettings } from "../main/appsettings.js";

installStandardApps();
// Not Slack: the point is that nothing here knows what the app is for.
registerApps({
	name: "needy",
	summary: "an app that needs things",
	label: "Needy",
	about: "Wants a token, an endpoint, a region and a flag.",
	defaults: { budget: 100, anchor: "bottom" },
	installable: true,
	config: Type.Object({
		token: Type.String({ title: "Token", description: "The one it acts as.", secret: true }),
		baseUrl: Type.Optional(Type.String({ title: "API base", description: "Where.", default: "https://api.example" })),
		region: Type.Optional(Type.Unsafe({ title: "Region", type: "string", enum: ["eu", "us"], default: "us" })),
		retries: Type.Optional(Type.Integer({ title: "Retries", description: "How many.", default: 3 })),
		loud: Type.Optional(Type.Boolean({ title: "Loud", default: false })),
	}),
	verify: (config) => `acting as ${String(config.token).slice(0, 4)} at ${config.baseUrl} (${config.region})`,
	verbs: [],
	act: () => "nothing",
	open: () => {},
	status: () => "",
});

const shell = { ...process.env };
let dir = "";
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "blit-appsettings-"));
	process.env.BLIT_HOME = dir;
	process.env.HOME = dir;
});
afterEach(() => {
	for (const name of Object.keys(process.env)) if (!(name in shell)) delete process.env[name];
	Object.assign(process.env, shell);
});

const needy = () => appSettings().find((entry) => entry.app === "needy");

describe("what the page is told", () => {
	test("the declaration, what is set, and what is missing — never a secret", () => {
		const entry = needy();
		assert.ok(entry, "an app that declares settings is not listed");
		assert.equal(entry.label, "Needy");
		assert.deepEqual(Object.keys(entry.schema.properties ?? {}), ["token", "baseUrl", "region", "retries", "loud"]);
		assert.equal(entry.schema.properties?.token?.secret, true, "the secret is not marked as one");
		assert.deepEqual(
			entry.values.token,
			{ set: false },
			`an unset secret came back as ${JSON.stringify(entry.values.token)}`,
		);
		assert.equal(entry.values.baseUrl, "https://api.example", "a default is not shown as the value in force");
		assert.deepEqual(entry.missing, ["token"], `missing came back as ${entry.missing}`);
		assert.equal(entry.verifiable, true);
	});

	test("an app that declares nothing is not listed", () => {
		assert.ok(!appSettings().some((entry) => entry.app === "editor"), "an app with no settings has a form");
	});
});

describe("keeping them", () => {
	test("a secret goes to the key file, the rest to apps.json, and both reach this process", () => {
		const after = setAppSettings("needy", {
			token: "xoxb-secret-1234",
			baseUrl: "https://eu.example",
			retries: "5",
			loud: true,
		});
		const entry = after.find((item) => item.app === "needy");
		assert.ok(entry);
		assert.deepEqual(entry.values.token, { set: true });
		assert.equal(entry.values.baseUrl, "https://eu.example");
		assert.equal(entry.values.retries, 5, "a number typed as text was not read as one");
		assert.equal(entry.values.loud, true);
		assert.deepEqual(entry.missing, []);
		assert.ok(!JSON.stringify(after).includes("secret-1234"), "the secret is on its way to the page");

		const env = readFileSync(keysFile(), "utf8");
		assert.ok(env.includes("UMWELT_KEY_NEEDY_TOKEN=xoxb-secret-1234"), `the key file holds:\n${env}`);
		assert.equal(process.env.UMWELT_KEY_NEEDY_TOKEN, "xoxb-secret-1234", "the secret did not reach this process");
		const apps = JSON.parse(readFileSync(appsFile(), "utf8"));
		assert.deepEqual(apps, { needy: { baseUrl: "https://eu.example", retries: 5, loud: true } });
		assert.ok(!JSON.stringify(apps).includes("xoxb"), "the secret landed in apps.json");
		for (const file of [keysFile(), appsFile()]) {
			assert.equal(statSync(file).mode & 0o077, 0, `${file} is mode ${(statSync(file).mode & 0o777).toString(8)}`);
		}
		// And the store the apps read through agrees.
		assert.equal(blitStore().secret("needy-token"), "xoxb-secret-1234");
		assert.equal(blitStore().config("needy").baseUrl, "https://eu.example");
	});

	test("a blank secret keeps the stored one; a blank field goes back to its default; null forgets", () => {
		setAppSettings("needy", { token: "xoxb-secret-1234", baseUrl: "https://eu.example" });
		let entry = setAppSettings("needy", { token: "", baseUrl: "" }).find((item) => item.app === "needy");
		assert.deepEqual(entry?.values.token, { set: true }, "a blank secret forgot the stored one");
		assert.equal(entry?.values.baseUrl, "https://api.example", "a blank field did not go back to its default");
		entry = setAppSettings("needy", { token: null }).find((item) => item.app === "needy");
		assert.deepEqual(entry?.values.token, { set: false }, "null did not forget the secret");
		assert.ok(
			!readFileSync(keysFile(), "utf8").includes("UMWELT_KEY_NEEDY_TOKEN"),
			"the forgotten secret is still in the file",
		);
	});

	test("a wrong value is refused by the field's own name, and nothing is written", () => {
		/** @type {[Record<string, unknown>, RegExp][]} */
		const wrong = [
			[{ retries: "many" }, /Retries must be a number/],
			[{ retries: "1.5" }, /Retries must be a whole number/],
			[{ region: "mars" }, /Region must be one of eu, us/],
			[{ token: "one\ntwo" }, /Token has a line break/],
			[{ colour: "red" }, /no setting 'colour'/],
		];
		for (const [values, what] of wrong) {
			assert.throws(() => setAppSettings("needy", values), what, `${JSON.stringify(values)} was accepted`);
		}
		assert.ok(!existsSync(appsFile()), "a refused write still made apps.json");
		assert.throws(() => setAppSettings("editor", { anything: 1 }), /has no settings/);
	});

	test("a hand-written apps.json survives a write, and another app's entry is left alone", () => {
		writeFileSync(appsFile(), JSON.stringify({ other: { hue: "green" } }));
		setAppSettings("needy", { baseUrl: "https://eu.example" });
		assert.deepEqual(JSON.parse(readFileSync(appsFile(), "utf8")), {
			other: { hue: "green" },
			needy: { baseUrl: "https://eu.example" },
		});
	});
});

describe("checking them first", () => {
	test("the candidate is laid over what is stored, a blank secret meaning the stored one", async () => {
		setAppSettings("needy", { token: "xoxb-secret-1234" });
		assert.equal(
			await verifyAppSettings("needy", { token: "", baseUrl: "https://eu.example", region: "eu" }),
			"acting as xoxb at https://eu.example (eu)",
		);
		assert.equal(
			await verifyAppSettings("needy", { token: "xoxp-other" }),
			"acting as xoxp at https://api.example (us)",
		);
		await assert.rejects(verifyAppSettings("editor", {}), /has no settings/);
	});
});

describe("the old key file", () => {
	// Until 0.2.0: a token kept per workspace is the one Slack token now.
	test("a per-workspace Slack token is read as the Slack token", () => {
		writeFileSync(keysFile(), "UMWELT_KEY_SLACK_BOTIVERSE=xoxb-old-style\n");
		loadKeys();
		assert.equal(process.env.UMWELT_KEY_SLACK_TOKEN, "xoxb-old-style", "the old variable was not carried over");
	});
	test("but never over one that is there", () => {
		writeFileSync(keysFile(), "UMWELT_KEY_SLACK_BOTIVERSE=xoxb-old-style\nUMWELT_KEY_SLACK_TOKEN=xoxb-new\n");
		loadKeys();
		assert.equal(process.env.UMWELT_KEY_SLACK_TOKEN, "xoxb-new");
	});
});
