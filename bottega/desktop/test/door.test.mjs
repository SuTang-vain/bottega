/** The text door from the chat: `/git status` is git's verb, said by the person.
 *
 * The page used to draw a card per installed app with an input of its own, and
 * three empty cards sat over the conversation. Now the conversation's box is
 * the one door: a line that starts with a slash and names an app of this chat
 * that is reached through the text door is that app's verb, applied as the
 * person's action; any other line — including a slash that names nothing of
 * the kind — is said to the agent.
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { installStandardApps } from "@bottega/apps/index.ts";
import { registerApps } from "@bottega/core/app.ts";
import { Agent } from "../main/agent.js";
import { createWorkspace } from "../main/workspaces.js";

installStandardApps();
registerApps({
	name: "vc",
	summary: "a program behind the text door",
	installable: true,
	defaults: { budget: 100, anchor: "bottom" },
	verbs: [{ name: "status", description: "The tree.", run: async () => "clean" }],
});

const shell = { ...process.env };
let dir;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "bottega-door-"));
	process.env.BOTTEGA_HOME = dir;
	process.env.HOME = dir;
});
afterEach(() => {
	for (const name of Object.keys(process.env)) if (!(name in shell)) delete process.env[name];
	Object.assign(process.env, shell);
});

/** An agent whose session records what reached it instead of running. */
async function agentWith(apps) {
	const ws = await createWorkspace(dir, { provider: "faux", model: "faux", apps });
	const agent = new Agent(ws, () => {});
	/** @type {{ said: string[]; acted: { name: string; arguments: unknown }[] }} */
	const seen = { said: [], acted: [] };
	agent.session.submit = (line) => {
		seen.said.push(line);
	};
	agent.session.act = (call) => {
		seen.acted.push(call);
	};
	return { agent, seen };
}

describe("the slash door", () => {
	test("a slash line naming an app of the chat is that app's verb, as the person's action", async () => {
		const { agent, seen } = await agentWith(["chat", "vc"]);
		agent.submit("/vc status");
		assert.deepEqual(seen.said, []);
		assert.deepEqual(
			seen.acted.map((call) => ({ name: call.name, arguments: call.arguments })),
			[{ name: "app", arguments: { app: "vc", input: "status" } }],
		);
	});

	test("the rest of the line is the verb's line, verbatim", async () => {
		const { agent, seen } = await agentWith(["chat", "vc"]);
		agent.submit('  /vc log n=5 title="fix the build"  ');
		assert.deepEqual(seen.acted[0]?.arguments, { app: "vc", input: 'log n=5 title="fix the build"' });
	});

	test("a slash naming no such app, or an app not in this chat, is said to the agent", async () => {
		const { agent, seen } = await agentWith(["chat"]);
		agent.submit("/vc status");
		agent.submit("/usr/bin is where it lives");
		assert.deepEqual(seen.acted, []);
		assert.deepEqual(seen.said, ["/vc status", "/usr/bin is where it lives"]);
	});

	test("a standard app is not behind the door: a slash naming it is words", async () => {
		const { agent, seen } = await agentWith(["chat", "files"]);
		agent.submit("/files ls");
		assert.deepEqual(seen.acted, []);
		assert.deepEqual(seen.said, ["/files ls"]);
	});
});
