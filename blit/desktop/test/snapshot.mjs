/** The wire format, without a window or a model.
 *
 * Builds a workspace, drives real syscalls into it — a read, a listing, a
 * command, a note, a task — and prints what the page would be handed. Every bug
 * this app has had so far was in that translation, and none of them needed
 * Electron to find.
 *
 *     node test/snapshot.mjs
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyAction, bootstrapWorkspace } from "@umwelt/core/actions.ts";
import { DEFAULT_APPS } from "@umwelt/core/apps/index.ts";
import { captureFrame } from "@umwelt/core/trajectory.ts";
import { Workspace } from "@umwelt/core/workspace.ts";
import { snapshot, windowFromFrame } from "../main/snapshot.js";

const dir = mkdtempSync(join(tmpdir(), "blit-desktop-"));
// The store goes with it. Without this every run of the tests leaves a project
// directory in the person's `~/.blit` — which is exactly the litter this app
// puts in front of them, in a list they have to read.
process.env.BLIT_HOME = dir;
writeFileSync(join(dir, "solver.py"), "def add(a, b):\n    return a + b\n\n\ndef main():\n    print(add(2, 3))\n");
writeFileSync(join(dir, "SPEC.md"), "# spec\n\nadd returns the sum.\n");

const ws = await bootstrapWorkspace(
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
	{ budget: 6000, cwd: dir },
);

const ctx = { workdir: dir };
const call = (name, args) => applyAction(ws, { type: "toolCall", id: "t", name, arguments: args }, ctx);

await call("read", { path: join(dir, "solver.py") });
await call("grep", { pattern: "add", path: dir });
await call("sh", { command: "echo hello && echo world" });
await call("note_add", { text: "add() lives in solver.py", source: "solver.py" });
await call("task_add", { project: "floats", text: "make add() handle floats", acceptance: "pytest passes" });
await call("task_update", { task: "t1", status: "doing" });

const state = snapshot(ws, { busy: null, feed: [], doc: null });

console.log(
	`session ${state.session.id} · ${state.screen.used}/${state.screen.budget} tok · ${state.windows.length} windows\n`,
);
for (const win of state.windows) {
	const keys = Object.keys(win.data).join(", ");
	console.log(
		`${win.id.padEnd(4)} ${win.app.padEnd(9)} paint=${String(win.paint).padStart(2)} ` +
			`${win.onScreen ? "on " : "off"} ~${String(win.view.cost).padStart(5)} tok  ` +
			`lines ${win.view.from}-${win.view.to}/${win.view.total}  data{${keys}}  ${win.status.slice(0, 40)}`,
	);
}

// The claims the page relies on, checked rather than eyeballed.
const editor = state.windows.find((win) => win.app === "editor");
const terminal = state.windows.find((win) => win.app === "terminal");
const tasks = state.windows.find((win) => win.app === "tasks");
const fail = [];
if (!editor?.data.regions.length) fail.push("editor has no regions");
if (editor && editor.data.regions[0].lines[0] !== "def add(a, b):") fail.push("editor line 1 is not the file's line 1");
if (terminal?.data.command !== "echo hello && echo world") fail.push("terminal lost its command");
if (terminal?.data.code !== 0) fail.push("terminal lost its exit code");
if (!tasks?.data.projects.length) fail.push("tasks lost its plan");
if (state.windows.some((win) => win.paint === -1 && win.onScreen)) fail.push("an on-screen window has no paint order");

const frame = captureFrame(ws, 1);
for (const live of state.windows) {
	const replayed = windowFromFrame(frame.windows.find((win) => win.id === live.id));
	if (!replayed) {
		fail.push(`frame lost ${live.id}`);
		continue;
	}
	if (JSON.stringify(replayed.data) !== JSON.stringify(live.data)) {
		fail.push(`${live.app} ${live.id} is not the same data live and from a frame`);
	}
}

console.log(fail.length ? `\nFAIL\n  ${fail.join("\n  ")}` : "\nok");
process.exitCode = fail.length ? 1 : 0;
