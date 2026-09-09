/** A recorded frame plays back as the screen the model was shown. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { bootstrapWorkspace } from "./actions.ts";
import { type AppDef, registerApps, Type } from "./app.ts";
import { renderFrame, renderWorkspace } from "./render.ts";
import { envStore } from "./store.ts";
import { captureFrame, type Frame } from "./trajectory.ts";
import type { Workspace, WorkspaceConfig } from "./workspace.ts";

const roots: string[] = [];

async function workspace(apps: string[]): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "umwelt-frame-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config: WorkspaceConfig = { provider: "faux", model: "faux", workdir, apps, order: "stable", retries: 0 };
	return bootstrapWorkspace("frame", config, { store: envStore(root), cwd: root });
}

/** An app that owns its body, so its bar carries no line range. */
const counter: AppDef<{ n: number }> = {
	name: "counter",
	summary: "a number",
	defaults: { budget: 100, anchor: "top" },
	openAtStart: "0",
	verbs: [{ name: "add", description: "Add one.", params: Type.Object({}) }],
	async act(_call, ctx) {
		const win = await ctx.door();
		win.state.n = Number(win.state.n) + 1;
		return `now ${win.state.n}`;
	},
	open(arg, win) {
		win.state.n = Number(arg) || 0;
		win.title = "counter";
	},
	status: (win) => `n=${win.state.n}`,
	body: (win) => [`count: ${win.state.n}`],
};

/** An app with nothing but a buffer, cut to a budget it cannot fit, under a line of chrome. */
const log: AppDef<Record<string, never>> = {
	name: "log",
	summary: "lines, newest at the bottom",
	defaults: { budget: 80, anchor: "bottom" },
	openAtStart: "",
	verbs: [{ name: "say", description: "Append a line.", params: Type.Object({}) }],
	async act(_call, ctx) {
		const win = await ctx.door();
		win.lines.push("said");
		return "ok";
	},
	open(_arg, win) {
		win.title = "log";
	},
	status: () => "log",
	chrome: () => ["── tail ──"],
};

/** The live screen without its status line — the part a frame records. */
function screenWithoutStatus(ws: Workspace): string {
	const screen = renderWorkspace(ws);
	const cut = screen.lastIndexOf("\n\n─── screen · step");
	assert.ok(cut > 0, "the live screen has no status line to cut");
	return `${screen.slice(0, cut).trimEnd()}\n`;
}

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("a frame", () => {
	test("renders as the screen the model was shown, minus the status line", async () => {
		registerApps(counter);
		registerApps(log);
		const ws = await workspace(["counter", "log"]);
		const logWin = ws.windows.find((win) => win.app === "log");
		assert.ok(logWin);
		for (let i = 1; i <= 60; i += 1) logWin.lines.push(`line ${i} of the log, long enough to spend tokens`);
		// Pinned, so the allocator cannot hand it the room to show everything.
		logWin.fixed = 80;
		const expected = screenWithoutStatus(ws);
		// The parts that only the live path could have got wrong: a body the app
		// laid out, and a slice with a marker for what is above it.
		assert.match(expected, /─── w\d+ counter · counter · n=0 ───\ncount: 0/);
		assert.match(expected, /─── w\d+ log · log · ln \d+-60\/60 ───\n── tail ──\n⋮ \d+ line\(s\) above/);
		assert.equal(renderFrame(captureFrame(ws, 1)), expected);
	});

	test("records the title and the status apart, and reads an old frame that merged them", async () => {
		const ws = await workspace(["counter", "log"]);
		const frame = captureFrame(ws, 1);
		const counted = frame.windows.find((win) => win.app === "counter");
		assert.ok(counted);
		assert.equal(counted.title, "counter");
		assert.equal(counted.holding, "n=0");
		// A frame from before `title` was the title plainly: an untitled window
		// stored its status there, and the bar must not say it twice.
		const old: Pick<Frame, "windows"> = {
			windows: frame.windows.map((win) => ({ ...win, title: "n=0", holding: "n=0", app: "nobody" })),
		};
		const screen = renderFrame(old);
		assert.match(screen, /^WORKSPACE\n/);
		assert.match(screen, /─── w\d+ nobody · n=0 · empty ───/);
		assert.doesNotMatch(screen, /n=0 · n=0/);
	});
});
