/** An MCP server as an app: its tools reached, its answers windowed, its changes arriving.
 *
 * Drives a real server on stdio — `test-server.ts`, a counter with a look,
 * an act and a resource — through the app, and asserts on the screen.
 *
 *     node --test mcp.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace } from "@umwelt/core/actions.ts";
import { getApp, registerApps } from "@umwelt/core/app.ts";
import { renderWorkspace } from "@umwelt/core/render.ts";
import { envStore } from "@umwelt/core/store.ts";
import type { Workspace } from "@umwelt/core/workspace.ts";
import { disconnect, isMcpSpec, type McpSpec, mcpApp } from "./index.ts";

const SERVER = new URL("./test-server.ts", import.meta.url).pathname;

const counter: McpSpec = {
	name: "counter",
	summary: "a counter on an MCP server",
	server: { command: "node", args: [SERVER] },
};
const noted: McpSpec = {
	...counter,
	name: "noted",
	windows: { get_note: "note {id}" },
	refresh: { set_note: ["note {id}"] },
};
const prefixed: McpSpec = {
	...counter,
	name: "prefixed",
	server: { command: "node", args: [SERVER], env: { PREFIX: "ctr-" } },
	windows: { get_note: "note {id}" },
};
registerApps(mcpApp(counter), mcpApp(noted), mcpApp(prefixed));

const roots: string[] = [];
after(async () => {
	await disconnect("counter");
	await disconnect("noted");
	await disconnect("prefixed");
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function workspace(app: string): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "umwelt-mcp-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	return bootstrapWorkspace(
		"m",
		{ provider: "faux", model: "faux", workdir, apps: [app], order: "stable" },
		{ store: envStore(root), cwd: root },
	);
}

const say = async (ws: Workspace, app: string, input: string) =>
	(await applyAction(ws, { type: "toolCall", id: "t", name: "app", arguments: { app, input } })).note;

const titled = (ws: Workspace, app: string, title: string) =>
	ws.windows.find((win) => win.app === app && win.title === title);

describe("the server as an app", () => {
	test("is reached at the start, so the catalog lists its tools and the front door its instructions", async () => {
		const ws = await workspace("counter");
		const screen = renderWorkspace(ws);
		assert.match(screen, /counter · server/);
		assert.match(screen, /4 tool\(s\), resources/);
		assert.match(screen, /Count things\. Read before you write\./);
		for (const verb of [
			"get_count",
			"get_note <id>",
			"add <by>",
			"set_note <id> <text>",
			"resources",
			"resource <uri>",
			"refresh",
		]) {
			assert.ok(screen.includes(`  ${verb} —`), `catalog lists ${verb}`);
		}
	});

	test("a read-only tool is a look: its answer is a window named after the call", async () => {
		const ws = await workspace("counter");
		assert.match(await say(ws, "counter", "get_count"), /^get_count: 1 line\(s\) — w\d+$/);
		assert.equal(titled(ws, "counter", "get_count")?.lines[0], "count is 0");
		await say(ws, "counter", "get_note n1");
		assert.equal(titled(ws, "counter", "get_note id=n1")?.lines[0], "first note");
	});

	test("an act answers in a line and draws the open windows again", async () => {
		const ws = await workspace("counter");
		await say(ws, "counter", "get_count");
		assert.equal(await say(ws, "counter", "add 2"), "added 2");
		assert.equal(titled(ws, "counter", "get_count")?.lines[0], "count is 2");
	});

	test("a rule names the window, and an act names what it redraws", async () => {
		const ws = await workspace("noted");
		await say(ws, "noted", "get_note n1");
		assert.ok(titled(ws, "noted", "note n1"), "the rule's title");
		await say(ws, "noted", "get_count");
		await say(ws, "noted", "set_note n1 second thoughts");
		assert.equal(titled(ws, "noted", "note n1")?.lines[0], "second thoughts");
	});

	test("a resource is a window, and the server's word that it changed lands at the next step", async () => {
		const ws = await workspace("counter");
		assert.match(await say(ws, "counter", "resource counter://count"), /^counter:\/\/count: 1 line\(s\)/);
		const win = titled(ws, "counter", "counter://count");
		assert.ok(win);
		const before = win.lines[0];
		await say(ws, "counter", "add 1");
		// The notification arrives on the connection; give it a moment, then step.
		await new Promise((done) => setTimeout(done, 200));
		getApp("counter").onStep?.(
			win,
			{ step: 1, text: "", thinking: "", actions: [] },
			{
				ws,
				workdir: ws.data.config.workdir,
				actor: "agent",
				step: 1,
				config: {},
			},
		);
		assert.notEqual(win.lines[0], before);
		assert.match(win.lines[0] ?? "", /^resource says \d+$/);
	});

	test("a prefix every tool shares is left off the verbs, and a rule may name the verb", async () => {
		const ws = await workspace("prefixed");
		const screen = renderWorkspace(ws);
		assert.ok(screen.includes("  get_count —"), "the verb without its prefix");
		assert.ok(!screen.includes("ctr-get_count"), "and not with it");
		await say(ws, "prefixed", "get_note n1");
		assert.ok(titled(ws, "prefixed", "note n1"), "the rule, spelled by the verb");
		assert.equal(await say(ws, "prefixed", "add 3"), "added 3");
	});

	test("describe opens what a verb takes, and a line of JSON is the arguments by name", async () => {
		const ws = await workspace("counter");
		assert.match(await say(ws, "counter", "describe set_note"), /^describe set_note — w\d+$/);
		const text = titled(ws, "counter", "describe set_note")?.lines.join("\n") ?? "";
		assert.match(text, /Write a note\./);
		assert.match(text, /id: string/);
		assert.match(text, /text: string/);
		assert.equal(await say(ws, "counter", 'set_note {"id": "n2", "text": "from json"}'), "n2 written");
		await say(ws, "counter", "get_note n2");
		assert.equal(titled(ws, "counter", "get_note id=n2")?.lines[0], "from json");
	});

	test("a tool that fails is a refusal with the server's words", async () => {
		const ws = await workspace("counter");
		assert.match(await say(ws, "counter", "get_note n9"), /no note n9/);
	});

	test("a manifest is checked for what it needs", () => {
		assert.ok(isMcpSpec(counter));
		assert.ok(isMcpSpec({ name: "x", summary: "y", server: { url: "https://example.com/mcp" } }));
		assert.ok(!isMcpSpec({ name: "x", summary: "y" }));
	});
});
