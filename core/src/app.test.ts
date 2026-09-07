/** Core with no apps in it, and with one it has never heard of. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace, personActs, setApps, toolsFor } from "./actions.ts";
import { type AppCtx, type AppDef, getApp, knownApps, registerApps } from "./app.ts";
import { systemPrompt } from "./prompt.ts";
import { renderWorkspace } from "./render.ts";
import { envStore } from "./store.ts";
import type { Workspace, WorkspaceConfig } from "./workspace.ts";

const roots: string[] = [];

async function workspace(apps: string[]): Promise<{ ws: Workspace; ctx: AppCtx }> {
	const root = mkdtempSync(join(tmpdir(), "umwelt-app-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config: WorkspaceConfig = { provider: "faux", model: "faux", workdir, apps, order: "stable", retries: 0 };
	return { ws: await bootstrapWorkspace("app", config, { store: envStore(root), cwd: root }), ctx: { workdir } };
}

/** An app that is nothing but a counter: the smallest thing the contract admits. */
const counter: AppDef = {
	name: "counter",
	summary: "a number, and a way to add to it",
	defaults: { budget: 100, anchor: "top" },
	openAtStart: "0",
	verbs: ["add"],
	open(arg, win) {
		win.state.n = Number(arg) || 0;
		win.title = "counter";
	},
	status: (win) => `n=${win.state.n}`,
	body: (win) => [`count: ${win.state.n}`],
	input(text, ctx) {
		const [verb, by] = text.trim().split(/\s+/);
		if (verb !== "add") throw new Error(`counter knows add, not '${verb}'`);
		ctx.win.state.n = Number(ctx.win.state.n) + (Number(by) || 1);
		return `now ${ctx.win.state.n}`;
	},
};

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("the app registry", () => {
	test("core starts with no apps, and says so when asked for one", async () => {
		assert.deepEqual(knownApps(), []);
		assert.throws(() => getApp("chat"), /no apps are registered/);
		const { ws } = await workspace([]);
		assert.deepEqual(ws.windows, []);
		const tools = toolsFor([]).map((tool) => tool.name);
		assert.ok(tools.includes("close") && tools.includes("focus"), "the window controls are core's own");
		assert.ok(!tools.includes("app"), "no verbs, so no app action");
		assert.match(systemPrompt([]), /the chat app is how you speak/);
		assert.doesNotMatch(renderWorkspace(ws), /counter/);
	});

	test("an app core has never heard of works once registered, through the contract alone", async () => {
		registerApps(counter);
		assert.deepEqual(knownApps(), ["counter"]);
		assert.throws(() => getApp("editor"), /available: counter/);
		const { ws, ctx } = await workspace(["counter"]);
		assert.deepEqual(
			ws.windows.map((win) => [win.app, win.state.n]),
			[["counter", 0]],
		);
		assert.ok(toolsFor(["counter"]).some((tool) => tool.name === "app"));
		assert.match(systemPrompt(["counter"]), /counter/);
		const done = await applyAction(
			ws,
			{ type: "toolCall", id: "t", name: "app", arguments: { app: "counter", input: "add 4" } },
			ctx,
		);
		assert.match(done.note, /now 4/);
		assert.match(renderWorkspace(ws), /count: 4/);
	});
});

describe("the person acting", () => {
	test("a person's action goes through the same door, attributed to them, and is not the agent's repetition", async () => {
		registerApps(counter);
		const { ws, ctx } = await workspace(["counter"]);
		const done = await personActs(
			ws,
			{ type: "toolCall", id: "u1", name: "app", arguments: { app: "counter", input: "add 2" } },
			ctx,
		);
		assert.match(done.note, /now 2/);
		assert.equal(ws.windows[0]?.state.n, 2, "the world did not change");
		assert.equal(ws.data.recent.length, 0, "a person's action was counted as the agent repeating itself");
		assert.equal(ws.data.lastChangeStep, ws.data.step, "the change was not noticed as one");
	});
});

describe("changing a workspace's apps", () => {
	test("an app that leaves takes its windows, and one that arrives opens its first", async () => {
		registerApps(counter, { ...counter, name: "other", openAtStart: undefined });
		const { ws, ctx } = await workspace(["counter", "other"]);
		assert.deepEqual(
			ws.windows.map((win) => win.app),
			["counter"],
		);
		await setApps(ws, ["other"], ctx);
		assert.deepEqual(ws.data.config.apps, ["other"]);
		assert.equal(ws.windows.length, 0, "the counter's window outlived the counter");
		await setApps(ws, ["other", "counter"], ctx);
		assert.deepEqual(
			ws.windows.map((win) => win.app),
			["counter"],
			"the counter came back without its window",
		);
		await assert.rejects(setApps(ws, ["nothing"], ctx), /unknown app/);
		assert.deepEqual(ws.data.config.apps, ["other", "counter"], "a failed change still changed something");
	});
});
