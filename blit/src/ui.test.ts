/** End-to-end UI tests for the apps — rendered into one dimension.
 *
 * The screen is deterministic text, so it can be asserted on the way a browser
 * UI is asserted on through the DOM. Every test here goes through the same path
 * the model does: dispatch a real tool call, then read `renderWorkspace`.
 *
 * The assertions are deliberately about **rendered output**, never internal
 * state. An action that mutates a window but does not change what the model
 * sees has not happened, as far as the agent is concerned — and most of the
 * bugs this harness has produced were exactly that shape: an interface quietly
 * doing something other than what it was asked, with the screen never saying so.
 *
 *     node --test src/ui.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, openWindow } from "./actions.ts";
import type { AppCtx } from "./apps/index.ts";
import { renderWorkspace } from "./render.ts";
import { Workspace, type WorkspaceConfig } from "./workspace.ts";

const FILES: Record<string, string> = {
	"data.py": ["ITEMS = [", '    ("apple", 3, 1.25),', '    ("date", 2, 3.00),', "]", "", "def line_total(q, p):", "    return q + p"].join("\n"),
	"main.py": ["from data import ITEMS", "", "print(len(ITEMS))"].join("\n"),
	"SPEC.md": ["# spec", "", "A line total is quantity times price."].join("\n"),
};

const roots: string[] = [];

/** A workspace on a throwaway project, with the default four apps open. */
async function fixture(): Promise<{ ws: Workspace; ctx: AppCtx; workdir: string }> {
	const root = mkdtempSync(join(tmpdir(), "viewport-ui-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	for (const [name, body] of Object.entries(FILES)) writeFileSync(join(workdir, name), body);

	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: ["chat", "files", "editor", "journal"],
		order: "stable",
		retries: 0,
	};
	const ws = Workspace.create("ui", config, root);
	const ctx: AppCtx = { workdir };
	await openWindow(ws, "chat", "user", ctx);
	await openWindow(ws, "files", "", ctx);
	await openWindow(ws, "journal", "", ctx);
	return { ws, ctx, workdir };
}

/** Dispatch a tool call exactly as the loop would, and return its note. */
async function act(
	ws: Workspace,
	ctx: AppCtx,
	name: string,
	args: Record<string, unknown> = {},
): Promise<string> {
	const result = await applyAction(ws, { type: "toolCall", id: "t", name, arguments: args }, ctx);
	return result.note;
}

/** The block a window renders into, so assertions cannot match another window. */
function block(screen: string, id: string): string {
	const start = screen.indexOf(`─── ${id} `);
	assert.notEqual(start, -1, `window ${id} is not on the screen:\n${screen}`);
	const next = screen.indexOf("\n─── ", start + 1);
	return screen.slice(start, next === -1 ? undefined : next);
}

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("files", () => {
	test("files_select moves the cursor that every other files tool aims", async () => {
		const { ws, ctx } = await fixture();
		assert.match(block(renderWorkspace(ws), "w2"), /▸ data\.py/);

		await act(ws, ctx, "files_select", { name: "main.py" });
		const screen = block(renderWorkspace(ws), "w2");
		assert.match(screen, /▸ main\.py/);
		assert.doesNotMatch(screen, /▸ data\.py/);
	});

	test("files_select on a name that is not there says what is", async () => {
		const { ws, ctx } = await fixture();
		const note = await act(ws, ctx, "files_select", { name: "nope.py" });
		assert.match(note, /no entry 'nope\.py'/);
		// The rejection has to reach the window, not only the return value.
		assert.match(block(renderWorkspace(ws), "w2"), /\[error\].*nope\.py/s);
	});

	test("files_open hands the file to an editor window and focuses it", async () => {
		const { ws, ctx } = await fixture();
		assert.equal(ws.windows.filter((w) => w.app === "editor").length, 0);

		await act(ws, ctx, "files_select", { name: "SPEC.md" });
		await act(ws, ctx, "files_open");

		const screen = renderWorkspace(ws);
		const editor = ws.windows.find((w) => w.app === "editor");
		assert.ok(editor, "files_open did not create an editor window");
		assert.match(block(screen, editor.id), /\[SPEC\.md\]/);
		assert.match(block(screen, editor.id), /A line total is quantity times price\./);
		assert.match(block(screen, editor.id), /FOCUS/);
	});

	test("files_new and files_delete change the listing", async () => {
		const { ws, ctx } = await fixture();
		await act(ws, ctx, "files_new", { name: "notes.txt" });
		assert.match(block(renderWorkspace(ws), "w2"), /▸ notes\.txt/);

		await act(ws, ctx, "files_delete");
		const screen = block(renderWorkspace(ws), "w2");
		assert.doesNotMatch(screen, /notes\.txt/);
	});
});

describe("editor", () => {
	/** An editor with all three files open, SPEC.md current. */
	async function withTabs() {
		const f = await fixture();
		for (const name of ["data.py", "main.py", "SPEC.md"]) {
			await act(f.ws, f.ctx, "files_select", { name });
			await act(f.ws, f.ctx, "files_open");
		}
		const editor = f.ws.windows.find((w) => w.app === "editor");
		assert.ok(editor);
		return { ...f, editor };
	}

	test("editor_tab changes which tab is current and which content renders", async () => {
		const { ws, ctx, editor } = await withTabs();
		assert.match(block(renderWorkspace(ws), editor.id), /\[SPEC\.md\]/);

		await act(ws, ctx, "editor_tab", { tab: "data.py" });
		const screen = block(renderWorkspace(ws), editor.id);
		assert.match(screen, /\[data\.py\]/);
		assert.doesNotMatch(screen, /\[SPEC\.md\]/);
		assert.match(screen, /def line_total/);
	});

	test("editor_replace edits the current tab, and saving is not a separate step", async () => {
		const { ws, ctx, editor, workdir } = await withTabs();
		await act(ws, ctx, "editor_tab", { tab: "data.py" });
		await act(ws, ctx, "editor_replace", { old: "return q + p", new: "return q * p" });

		assert.match(block(renderWorkspace(ws), editor.id), /return q \* p/);
		assert.match(readFileSync(join(workdir, "data.py"), "utf8"), /return q \* p/, "the edit never reached disk");
	});

	test("editor_replace aimed at the wrong tab fails visibly rather than silently", async () => {
		const { ws, ctx, editor, workdir } = await withTabs();
		// SPEC.md is current; this text only exists in data.py.
		const note = await act(ws, ctx, "editor_replace", { old: "return q + p", new: "return q * p" });

		assert.match(note, /not in SPEC\.md/);
		assert.match(block(renderWorkspace(ws), editor.id), /\[error\]/);
		assert.match(readFileSync(join(workdir, "data.py"), "utf8"), /return q \+ p/, "the wrong file was edited");
	});

	test("background tabs peek, and editor_peek turns that off", async () => {
		const { ws, ctx, editor } = await withTabs();
		// SPEC.md is current, so data.py appears only as a peek.
		assert.match(block(renderWorkspace(ws), editor.id), /┄ data\.py/);

		await act(ws, ctx, "editor_peek", { tokens: 0 });
		const screen = block(renderWorkspace(ws), editor.id);
		assert.doesNotMatch(screen, /┄ data\.py/);
		assert.match(screen, /data\.py\(\d+\)/, "the tab bar should still list it");
	});

	test("editor_peek rejects the parameter it used to silently default", async () => {
		const { ws, ctx } = await withTabs();
		const note = await act(ws, ctx, "editor_peek", { lines: 0 });
		assert.match(note, /takes `tokens`/);
	});

	test("editor_goto moves the visible line range", async () => {
		const { ws, ctx, editor } = await withTabs();
		await act(ws, ctx, "editor_tab", { tab: "data.py" });
		await act(ws, ctx, "resize", { window: editor.id, tokens: 120 });

		const before = block(renderWorkspace(ws), editor.id);
		assert.match(before, /ln 1-/);
		await act(ws, ctx, "editor_goto", { line: 5 });
		assert.match(block(renderWorkspace(ws), editor.id), /ln 5-/);
	});
});

describe("chat", () => {
	test("chat_say reaches the window the user reads and the one the agent reads", async () => {
		const { ws, ctx } = await fixture();
		await act(ws, ctx, "chat_say", { text: "the total was wrong" });
		assert.match(block(renderWorkspace(ws), "w1"), /agent: the total was wrong/);
	});
});

describe("journal", () => {
	test("every action is recorded as the call that was made", async () => {
		const { ws, ctx } = await fixture();
		await act(ws, ctx, "files_select", { name: "main.py" });
		// The loop is what writes the journal, so drive it the way the loop does.
		const { recordStep } = await import("./actions.ts");
		recordStep(ws, 1, "looking for the bug", [
			{ name: "files_select", arguments: { name: "main.py" }, note: "w2: selected main.py" },
		]);

		const screen = block(renderWorkspace(ws), "w3");
		assert.match(screen, /s1\.0 +think looking for the bug/);
		assert.match(screen, /s1\.1 +files_select\(name=main\.py\) → selected main\.py/);
	});

	test("navigation is recorded too — it is the back stack", async () => {
		const { ws } = await fixture();
		const { recordStep } = await import("./actions.ts");
		recordStep(ws, 1, "", [{ name: "editor_tab", arguments: { tab: "SPEC.md" }, note: "switched to SPEC.md" }]);
		assert.match(block(renderWorkspace(ws), "w3"), /editor_tab\(tab=SPEC\.md\)/);
	});

	test("journal_find filters what renders, and says how much it hid", async () => {
		const { ws, ctx } = await fixture();
		const { recordStep } = await import("./actions.ts");
		for (let i = 1; i <= 6; i += 1) {
			recordStep(ws, i, "", [
				{ name: i % 2 ? "editor_goto" : "files_select", arguments: { n: i }, note: `did ${i}` },
			]);
		}
		assert.match(block(renderWorkspace(ws), "w3"), /6 operations/);

		await act(ws, ctx, "journal_find", { tool: "editor_goto" });
		const screen = block(renderWorkspace(ws), "w3");
		assert.match(screen, /3 match/);
		assert.doesNotMatch(screen, /files_select/);

		await act(ws, ctx, "journal_find", {});
		assert.match(block(renderWorkspace(ws), "w3"), /files_select/, "clearing the filter should bring it back");
	});

	test("the rolling view reports the total, not just what fits", async () => {
		const { ws, ctx } = await fixture();
		const { recordStep } = await import("./actions.ts");
		for (let i = 1; i <= 20; i += 1) {
			recordStep(ws, i, "", [{ name: "editor_goto", arguments: { line: i }, note: `to line ${i}` }]);
		}
		await act(ws, ctx, "journal_find", { limit: 5 });

		const screen = block(renderWorkspace(ws), "w3");
		assert.match(screen, /20 operations/, "the total has to be visible, or a tail reads as everything");
		assert.match(screen, /15 older/);
		assert.equal(/to line 20/.test(screen), true);
		assert.equal(/to line 15/.test(screen), false);
	});

	test("journal_expand opens one entry's arguments", async () => {
		const { ws, ctx } = await fixture();
		const { recordStep } = await import("./actions.ts");
		recordStep(ws, 3, "", [
			{ name: "editor_replace", arguments: { old: "a".repeat(80), new: "b" }, note: "replaced 1 occurrence(s)" },
		]);
		assert.doesNotMatch(block(renderWorkspace(ws), "w3"), /args \{/);

		await act(ws, ctx, "journal_expand", { entry: "s3.1" });
		assert.match(block(renderWorkspace(ws), "w3"), /args \{"old":"a+"/);
	});
});

describe("window manager", () => {
	test("resize changes what a window is allowed to spend, visibly", async () => {
		const { ws, ctx } = await fixture();
		await act(ws, ctx, "files_select", { name: "data.py" });
		await act(ws, ctx, "files_open");
		const editor = ws.windows.find((w) => w.app === "editor");
		assert.ok(editor);

		// Tight enough to actually clip a seven-line file, title bar allowance included.
		await act(ws, ctx, "resize", { window: editor.id, tokens: 45 });
		const small = block(renderWorkspace(ws), editor.id);
		assert.match(small, /~\d+\/45 tok/);
		assert.match(small, /line\(s\) below/, "a tight budget should leave content out of view");

		await act(ws, ctx, "resize", { window: editor.id, tokens: 900 });
		const large = block(renderWorkspace(ws), editor.id);
		assert.match(large, /~\d+\/900 tok/);
		assert.doesNotMatch(large, /line\(s\) below/);
	});

	test("scroll_window moves the visible range and says what is off it", async () => {
		const { ws, ctx } = await fixture();
		await act(ws, ctx, "files_select", { name: "data.py" });
		await act(ws, ctx, "files_open");
		const editor = ws.windows.find((w) => w.app === "editor");
		assert.ok(editor);
		await act(ws, ctx, "resize", { window: editor.id, tokens: 110 });

		await act(ws, ctx, "scroll_window", { window: editor.id, by: 3 });
		const screen = block(renderWorkspace(ws), editor.id);
		assert.match(screen, /⋮ 3 line\(s\) above/);
		assert.match(screen, /ln 4-/);
	});

	test("close removes a window from the context, and refuses the docked one", async () => {
		const { ws, ctx } = await fixture();
		assert.match(renderWorkspace(ws), /w2 files/);
		await act(ws, ctx, "close", { window: "w2" });
		assert.doesNotMatch(renderWorkspace(ws), /w2 files/);

		const note = await act(ws, ctx, "close", { window: "w3" });
		assert.match(note, /docked and cannot be closed/);
		assert.match(renderWorkspace(ws), /w3 journal/, "the journal must survive being closed");
	});

	test("the screen budget decides how many windows are in the context at all", async () => {
		const { ws, ctx } = await fixture();
		await act(ws, ctx, "files_select", { name: "data.py" });
		await act(ws, ctx, "files_open");
		assert.match(renderWorkspace(ws), /w2 files/);

		await act(ws, ctx, "screen_budget", { tokens: 400 });
		const screen = renderWorkspace(ws);
		assert.match(screen, /off screen/, "windows that no longer fit should be named, not vanish");
		assert.match(screen, /w3 journal/, "docked windows are never packed out");
	});

	test("the idle warning appears only after nothing has changed for a while", async () => {
		const { ws } = await fixture();
		const { recordStep } = await import("./actions.ts");
		recordStep(ws, 1, "", [{ name: "editor_replace", arguments: {}, note: "replaced 1 occurrence(s)" }]);
		ws.data.step = 2;
		assert.doesNotMatch(renderWorkspace(ws), /nothing has changed/);

		// Navigation does not count as something changing.
		for (let i = 2; i <= 6; i += 1) {
			recordStep(ws, i, "", [{ name: "editor_tab", arguments: { tab: "x" }, note: "switched" }]);
		}
		ws.data.step = 6;
		assert.match(renderWorkspace(ws), /nothing has changed in 5 steps/);
	});
});
