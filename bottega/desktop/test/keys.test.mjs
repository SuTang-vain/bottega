/** The key store: the other path a person cannot get past.
 *
 * Everything about a key is invisible until it is wrong — a line written in a
 * shape `store.ts` cannot read back, a file left world-readable, a removal that
 * takes the wrong variable with it — and none of it needs a window to check.
 * So this drives `keys.ts` against a temporary home and reads the file back
 * with bottega's own loader, which is the reader that has to agree.
 *
 *     node --test test/keys.test.mjs
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { keysFile, loadKeys } from "@bottega/host/store.ts";
import {
	addProvider,
	anyKey,
	keyStatus,
	offered,
	PROVIDERS,
	removeKey,
	removeProvider,
	setKey,
	setService,
} from "../../src/keys.ts";
import { allModels } from "../../src/models.ts";
import { customProviders } from "../../src/providers.ts";
import { readSettings } from "../../src/settings.ts";

// What the shell handed this process. `setKey` exports what it saves, so a key
// one test saved would come back in the next as a variable the shell set —
// which is the one kind the store must not touch. Put the environment back
// after every test, and give every test a store of its own.
const shell = { ...process.env };
let dir = "";

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "bottega-keys-"));
	// Both, because `keysFile()` prefers `BOTTEGA_HOME` and falls back to `HOME`: a
	// test that set one and not the other would be reading one store and writing
	// another.
	process.env.BOTTEGA_HOME = dir;
	process.env.HOME = dir;
});

afterEach(() => {
	for (const name of Object.keys(process.env)) if (!(name in shell)) delete process.env[name];
	Object.assign(process.env, shell);
});

const of = (id) => keyStatus().find((entry) => entry.id === id);

describe("the table of providers", () => {
	// Every service offered has to be one pi can actually be asked for, or the key
	// goes to a variable nothing reads and a row that can never be satisfied. This
	// is the whole risk of keeping a table of somebody else's names.
	test("every service offered is one pi can be asked for", async () => {
		const catalogue = allModels();
		for (const brand of PROVIDERS) {
			assert.ok(brand.services.length > 0, `'${brand.id}' offers no service`);
			for (const service of brand.services) {
				assert.ok(catalogue.getProvider(service.id), `pi has no provider '${service.id}'`);
				assert.ok(catalogue.getModel(service.id, service.model), `'${service.id}' does not serve '${service.model}'`);
				// The variable is pi's, not ours: set it and pi must consider that service
				// configured. A typo here is a key saved where nothing will look for it.
				const before = process.env[service.env];
				process.env[service.env] = "probe";
				assert.ok(await catalogue.checkAuth(service.id), `${service.env} does not configure '${service.id}'`);
				if (before === undefined) delete process.env[service.env];
				else process.env[service.env] = before;
			}
			// A brand with two endpoints must say which is which, or the chooser is two
			// identical lines.
			if (brand.services.length > 1) {
				const labels = brand.services.map((service) => service.where);
				assert.ok(
					labels.every(Boolean) && new Set(labels).size === labels.length,
					`'${brand.id}' cannot tell its services apart`,
				);
			}
		}
	});

	// The app is written in one language, and a table of other people's brand and
	// market names is the easiest place for that to quietly stop being true.
	test("every name is in the app's language, and is one name", () => {
		const plain = (text) => /^[\x20-\x7e]+$/.test(text);
		for (const brand of PROVIDERS) {
			assert.ok(plain(brand.name), `'${brand.name}' is not in the app's language`);
			// And a brand is one name: "Moonshot · Kimi" beside "api.moonshot.ai" says the
			// same company three times in one row.
			assert.ok(!brand.name.includes("·"), `'${brand.name}' is two names`);
			for (const service of brand.services) {
				assert.ok(!service.where || plain(service.where), `'${service.where}' is not in the app's language`);
			}
		}
	});

	// The split is real: at least one brand runs two services from one key variable,
	// which is the case the whole service model exists for.
	test("at least one brand runs two services from one key", () => {
		assert.ok(
			PROVIDERS.some((brand) => new Set(brand.services.map((service) => service.env)).size < brand.services.length),
			"nothing here shares a key between endpoints — has pi changed?",
		);
	});
});

describe("a key", () => {
	test("a fresh home has none", () => {
		assert.ok(!anyKey(), "a fresh home already has a key");
		assert.equal(of("openai")?.source, null, "an unconfigured provider is not reported as such");
	});

	test("saving one reaches this process and the page, and never the key itself", () => {
		setKey("openai", "sk-test-abcdefgh1234");
		assert.equal(process.env.OPENAI_API_KEY, "sk-test-abcdefgh1234", "the key did not reach this process");
		assert.equal(of("openai")?.source, "file", `openai came back as ${of("openai")?.source}`);
		assert.equal(of("openai")?.hint, "sk-tes…1234", `the hint is ${of("openai")?.hint}`);
		assert.ok(
			!keyStatus().some((entry) => JSON.stringify(entry).includes("abcdefgh")),
			"a whole key is on its way to the page",
		);
		assert.ok(anyKey(), "a saved key does not count as one");
	});

	// A file of secrets, at the mode a file of secrets should have.
	test("the store is readable by its owner alone", () => {
		setKey("openai", "sk-test-abcdefgh1234");
		assert.equal(
			statSync(keysFile()).mode & 0o077,
			0,
			`the store is mode ${(statSync(keysFile()).mode & 0o777).toString(8)}`,
		);
	});

	// bottega's own loader is the reader that matters: the CLI has to see what the app
	// wrote, in a process that never called `setKey`.
	test("bottega's own loader reads what the app wrote", () => {
		setKey("openai", "sk-test-abcdefgh1234");
		delete process.env.OPENAI_API_KEY;
		loadKeys();
		assert.equal(process.env.OPENAI_API_KEY, "sk-test-abcdefgh1234", "bottega's loader cannot read what the app wrote");
	});

	// Replacing goes over the line, rather than adding a second one for the same
	// variable — two would leave the earlier key in the file forever.
	test("replacing one goes over the line", () => {
		setKey("openai", "sk-test-abcdefgh1234");
		setKey("openai", "sk-test-second-key-9999");
		const text = readFileSync(keysFile(), "utf8");
		assert.equal(text.match(/^OPENAI_API_KEY=/gm)?.length, 1, "replacing a key left two lines for it");
		assert.equal(of("openai")?.hint, "sk-tes…9999", "replacing a key did not change what is reported");
	});

	// A key exported in the environment wins at every launch, so it must not be
	// offered for editing — a Replace button there writes a line nothing reads.
	test("one from the shell is reported as the shell's", () => {
		process.env.XAI_API_KEY = "xai-from-the-shell";
		assert.equal(of("xai")?.source, "env", `a shell variable came back as ${of("xai")?.source}`);
	});

	// Removing takes one variable and one line.
	test("removing one takes one variable and one line", () => {
		setKey("openai", "sk-test-second-key-9999");
		setKey("google", "gem-keep-this-one-4444");
		removeKey("openai");
		assert.equal(process.env.OPENAI_API_KEY, undefined, "a removed key is still in this process");
		assert.equal(of("openai")?.source, null, "a removed key is still reported");
		assert.equal(of("google")?.source, "file", "removing one key took another with it");
		assert.ok(!readFileSync(keysFile(), "utf8").includes("OPENAI_API_KEY"), "the removed line is still in the file");
		assert.ok(!/\n\s*\n\s*\n/.test(readFileSync(keysFile(), "utf8")), "removing a key left the file full of holes");
	});

	// What a paste gone wrong looks like. Both would be written as a line the file
	// cannot read back, which is a key that silently stops working.
	test("a paste gone wrong is refused", () => {
		for (const [bad, what] of [
			["   ", "an empty key"],
			["one\ntwo", "a key with a line break"],
		]) {
			assert.throws(() => setKey("deepseek", String(bad)), `${what} was accepted`);
		}
		assert.equal(of("deepseek")?.source, null, "a rejected key was stored anyway");
	});

	// A hand-written store is somebody's to keep: comments and unrelated lines
	// survive a write.
	test("a hand-written store survives a write", () => {
		mkdirSync(dirname(keysFile()), { recursive: true });
		writeFileSync(keysFile(), "# mine\nSOMETHING_ELSE=1\nGEMINI_API_KEY=gem-keep-this-one-4444\n");
		setKey("anthropic", "sk-ant-abcdefgh5555");
		const after = readFileSync(keysFile(), "utf8");
		assert.ok(after.includes("# mine") && after.includes("SOMETHING_ELSE=1"), "a write ate the rest of the file");
	});

	// And the store is what a new process would read.
	test("the store is what a new process would read", () => {
		setKey("anthropic", "sk-ant-abcdefgh5555");
		delete process.env.ANTHROPIC_API_KEY;
		loadKeys();
		assert.equal(process.env.ANTHROPIC_API_KEY, "sk-ant-abcdefgh5555", "a fresh process would not see the saved key");
	});
});

describe("which of a brand's endpoints a key is for", () => {
	const moonshot = () => keyStatus().find((entry) => entry.id === "moonshot");
	const minimax = () => keyStatus().find((entry) => entry.id === "minimax");

	// Moonshot resolves `moonshotai` and `moonshotai-cn` from one variable and the
	// two platforms do not share accounts, so a key alone cannot say which endpoint
	// will answer. Left unasked, pi reports both as configured and one of them 401s
	// with nothing on screen to explain it.
	test("a key shared between endpoints is ambiguous until a service is chosen", () => {
		process.env.MOONSHOT_API_KEY = "sk-moon-abcdefgh1234";
		assert.equal(moonshot()?.ambiguous, true, "a shared key was not flagged as ambiguous");
		assert.equal(moonshot()?.services.length, 3, `moonshot offers ${moonshot()?.services.length} services`);

		setService("moonshot", "moonshotai-cn");
		assert.equal(moonshot()?.service, "moonshotai-cn", `the choice did not stick: ${moonshot()?.service}`);
		assert.equal(moonshot()?.ambiguous, false, "a chosen service is still ambiguous");
		assert.equal(readSettings().services.moonshot, "moonshotai-cn", "the choice was not written down");
		assert.ok(
			!(existsSync(keysFile()) && readFileSync(keysFile(), "utf8").includes("moonshotai-cn")),
			"a preference landed in the key file",
		);
		// And the endpoint it is not is the one the picker must not offer.
		assert.ok(
			offered()
				.find((entry) => entry.id === "moonshot")
				?.shadowed.includes("moonshotai"),
			"the endpoint this key cannot reach is still on offer",
		);
	});

	// A brand whose endpoints have their own variables needs no choice: the key
	// names itself.
	test("a key with a variable of its own names its endpoint", () => {
		process.env.MINIMAX_CN_API_KEY = "mm-cn-abcdefgh1234";
		assert.equal(minimax()?.service, "minimax-cn", `minimax resolved to ${minimax()?.service}`);
		assert.equal(minimax()?.ambiguous, false, "an unambiguous key was flagged");
		assert.equal(
			offered().find((entry) => entry.id === "minimax")?.shadowed.length,
			0,
			"a distinct-variable sibling was shadowed",
		);
		// The model a fresh chat would use comes from the service, not the brand.
		assert.equal(minimax()?.model, "MiniMax-M3", `minimax defaults to ${minimax()?.model}`);
	});

	// Removing the key forgets the service too: a choice about a key that is gone
	// would outlive it and silently steer the next one.
	test("removing the key forgets the service too", () => {
		process.env.MOONSHOT_API_KEY = "sk-moon-abcdefgh1234";
		setService("moonshot", "moonshotai-cn");
		removeKey("moonshot");
		assert.equal(readSettings().services.moonshot, undefined, "the choice outlived the key");
	});
});

describe("endpoints of your own", () => {
	const proxy = () =>
		addProvider({
			name: "My Proxy",
			api: "openai-completions",
			baseUrl: "https://gateway.internal/v1/",
			key: "sk-proxy-abcdefgh1234",
			models: ["gpt-4o", " qwen3-coder ", "gpt-4o"],
			context: 128_000,
		});

	// The definition and the key are two files, and both have to land: a provider
	// with no key shows up asking for one, a key with no provider is litter.
	test("the definition and the key both land", () => {
		proxy();
		const mine = of("my-proxy");
		assert.equal(mine?.custom, true, "the endpoint is not reported as one of yours");
		assert.equal(mine?.source, "file", `the endpoint's key came back as ${mine?.source}`);
		assert.equal(mine?.env, "BOTTEGA_KEY_MY_PROXY", `the key went to ${mine?.env}`);
		assert.equal(mine?.model, "gpt-4o", `it defaults to ${mine?.model}, not the first model named`);
		const defined = customProviders().find((entry) => entry.id === "my-proxy");
		assert.equal(defined?.baseUrl, "https://gateway.internal/v1", `the URL kept its slash: ${defined?.baseUrl}`);
		assert.equal(defined?.models.length, 2, `two models named twice came out as ${defined?.models.length}`);
		assert.ok(anyKey(), "an endpoint with a key does not count as a provider you can use");

		// It is a provider like any pi ships, which is the whole point.
		assert.ok(allModels().getModel("my-proxy", "gpt-4o"), "the endpoint has no models in the catalog");
	});

	// What a half-filled form does. Each of these is a way to define a provider
	// that would fail at the first turn instead of at the moment it was described.
	test("a half-filled form is refused", () => {
		proxy();
		for (const [spec, what] of [
			[{ name: "", api: "openai-completions", baseUrl: "https://h/v1", models: ["m"] }, "a nameless endpoint"],
			[{ name: "x", api: "openai-completions", baseUrl: "gateway.internal", models: ["m"] }, "a URL with no scheme"],
			[{ name: "x", api: "openai-completions", baseUrl: "https://h/v1", models: [] }, "an endpoint with no models"],
			[{ name: "x", api: "carrier-pigeon", baseUrl: "https://h/v1", models: ["m"] }, "an unknown protocol"],
			[{ name: "OpenAI", api: "openai-completions", baseUrl: "https://h/v1", models: ["m"] }, "a name pi already uses"],
			[
				{ name: "My proxy", api: "openai-completions", baseUrl: "https://h/v1", models: ["m"] },
				"a name already taken here",
			],
		]) {
			assert.throws(() => addProvider(/** @type {any} */ (spec)), `${what} was accepted`);
		}
	});

	// Removing takes the definition and the key together.
	test("removing takes the definition and the key together", () => {
		proxy();
		removeProvider("my-proxy");
		assert.ok(!customProviders().length, "the definition outlived its removal");
		assert.equal(process.env.BOTTEGA_KEY_MY_PROXY, undefined, "the endpoint's key is still in this process");
		assert.ok(
			!readFileSync(keysFile(), "utf8").includes("BOTTEGA_KEY_MY_PROXY"),
			"the endpoint's key is still in the store",
		);
		assert.ok(!of("my-proxy"), "a removed endpoint is still reported");
	});
});
