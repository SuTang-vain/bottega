/** The wire format, without a window or a model.
 *
 * Builds a workspace, drives real actions into it — a read, a listing, a
 * command, a note, a task — and checks what the page would be handed. Every bug
 * this app has had so far was in that translation, and none of them needed
 * Electron to find.
 *
 *     node --test test/snapshot.test.mjs
 */

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, test } from "node:test";
import { DEFAULT_APPS, installStandardApps } from "@umwelt/apps/index.ts";
import { applyAction, bootstrapWorkspace } from "@umwelt/core/actions.ts";
import { captureFrame } from "@umwelt/core/trajectory.ts";
import { Workspace } from "@umwelt/core/workspace.ts";
import { blitStore } from "../../src/store.ts";
import { snapshot, windowFromFrame } from "../main/snapshot.js";

installStandardApps();

const dir = mkdtempSync(join(tmpdir(), "blit-desktop-"));
// The store goes with it. Without this every run of the tests leaves a project
// directory in the person's `~/.blit` — which is exactly the litter this app
// puts in front of them, in a list they have to read.
process.env.BLIT_HOME = dir;
writeFileSync(join(dir, "solver.py"), "def add(a, b):\n    return a + b\n\n\ndef main():\n    print(add(2, 3))\n");
writeFileSync(join(dir, "SPEC.md"), "# spec\n\nadd returns the sum.\n");

describe("what the page is handed", () => {
	/** @type {Awaited<ReturnType<typeof bootstrapWorkspace>>} */
	let ws;
	/** @type {ReturnType<typeof snapshot>} */
	let state;

	before(async () => {
		ws = await bootstrapWorkspace(
			Workspace.newSessionId(),
			{
				provider: "faux",
				model: "faux",
				baseUrl: null,
				thinking: null,
				workdir: dir,
				apps: [...DEFAULT_APPS],
				order: "stable",
				retries: 0,
				contextBudget: 32_000,
				instructions: null,
			},
			{ store: blitStore(), budget: 6000, cwd: dir },
		);

		const ctx = { workdir: dir };
		const call = (name, args) => applyAction(ws, { type: "toolCall", id: "t", name, arguments: args }, ctx);

		await call("read", { path: join(dir, "solver.py") });
		await call("grep", { pattern: "add", path: dir });
		await call("sh", { command: "echo hello && echo world" });
		await call("note_add", { text: "add() lives in solver.py", source: "solver.py" });
		await call("task_add", { project: "floats", text: "make add() handle floats", acceptance: "pytest passes" });
		await call("task_update", { task: "t1", status: "doing" });

		state = snapshot(ws, { busy: null, feed: [], doc: null });
	});

	// The claims the page relies on, checked rather than eyeballed.
	test("the editor shows the file from its first line", () => {
		const editor = state.windows.find((win) => win.app === "editor");
		assert.ok(editor?.data.regions.length, "editor has no regions");
		assert.equal(editor.data.regions[0].lines[0], "def add(a, b):", "editor line 1 is not the file's line 1");
	});

	test("the terminal keeps its command and its exit code", () => {
		const terminal = state.windows.find((win) => win.app === "terminal");
		assert.equal(terminal?.data.command, "echo hello && echo world", "terminal lost its command");
		assert.equal(terminal?.data.code, 0, "terminal lost its exit code");
	});

	test("the tasks window keeps its plan", () => {
		const tasks = state.windows.find((win) => win.app === "tasks");
		assert.ok(tasks?.data.projects.length, "tasks lost its plan");
	});

	test("every window on screen has a place in the paint order", () => {
		assert.ok(!state.windows.some((win) => win.paint === -1 && win.onScreen), "an on-screen window has no paint order");
	});

	test("a window is the same data live and from a frame", () => {
		const frame = captureFrame(ws, 1);
		for (const live of state.windows) {
			// The conversation is a log beside the workspace, not window state, so
			// a frame — which carries what the model was shown — cannot hand it back
			// as turns. Live, the page reads the log; from a frame, the buffer.
			if (live.app === "chat") continue;
			const recorded = frame.windows.find((win) => win.id === live.id);
			assert.ok(recorded, `frame lost ${live.id}`);
			const replayed = windowFromFrame(recorded);
			assert.equal(
				JSON.stringify(replayed.data),
				JSON.stringify(live.data),
				`${live.app} ${live.id} is not the same data live and from a frame`,
			);
		}
	});
});
