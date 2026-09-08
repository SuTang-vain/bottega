/** Every app's snapshot is the shape its view draws.
 *
 * The view and the snapshot are two halves of one app, written in two files;
 * this is the seam between them. Each app is driven the way the agent drives
 * it, then asked for its snapshot, and the view's own guard has to say yes.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { isBoardData } from "@umwelt/app-board/shape.ts";
import { isChatData } from "@umwelt/app-chat/shape.ts";
import { isEditorData } from "@umwelt/app-editor/shape.ts";
import { isFilesData } from "@umwelt/app-files/shape.ts";
import { isJournalData } from "@umwelt/app-journal/shape.ts";
import { isNotesData } from "@umwelt/app-notes/shape.ts";
import { isTasksData } from "@umwelt/app-tasks/shape.ts";
import { isTerminalData } from "@umwelt/app-terminal/shape.ts";
import { applyAction, bootstrapWorkspace, personActs, recordStep } from "@umwelt/core/actions.ts";
import { type AppCtx, getApp, type SnapshotView } from "@umwelt/core/app.ts";
import { personSays } from "@umwelt/core/roles.ts";
import { envStore } from "@umwelt/core/store.ts";
import type { Workspace, WorkspaceConfig } from "@umwelt/core/workspace.ts";
import { installStandardApps } from "./index.ts";

installStandardApps();

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const VIEW: SnapshotView = { from: 1, to: 50, total: 50, cost: 10 };

async function fixture() {
	const root = mkdtempSync(join(tmpdir(), "umwelt-shapes-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir);
	writeFileSync(join(workdir, "a.py"), "print(1)\nprint(2)\n");
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: ["chat", "files", "editor", "terminal", "notes", "tasks", "journal", "board"],
		order: "stable",
		retries: 0,
	};
	const ws = await bootstrapWorkspace("shapes", config, { store: envStore(root), cwd: workdir });
	const ctx: AppCtx = { workdir };
	return { ws, ctx };
}

const act = (ws: Workspace, ctx: AppCtx, name: string, args: Record<string, unknown>) =>
	applyAction(ws, { type: "toolCall", id: "t", name, arguments: args }, ctx);

function snapshotOf(ws: Workspace, app: string): unknown {
	const win = ws.windows.find((entry) => entry.app === app);
	assert.ok(win, `no ${app} window`);
	return getApp(app).snapshot?.(win, VIEW, ws);
}

/** The snapshot, once its view's guard has said yes to it. */
function shaped<T>(data: unknown, is: (value: unknown) => value is T, what: string): T {
	if (!is(data)) throw new assert.AssertionError({ message: `${what}'s snapshot is not the shape its view draws` });
	return data;
}

describe("each app's snapshot is what its view draws", () => {
	test("chat, files, editor, terminal, notes, tasks and journal, after a few actions", async () => {
		const { ws, ctx } = await fixture();
		personSays(ws, "make a.py print three times", 0);
		await act(ws, ctx, "app", { app: "chat", input: "post on it" });
		await act(ws, ctx, "read", { path: "a.py" });
		await act(ws, ctx, "sh", { command: "echo hi" });
		await act(ws, ctx, "grep", { pattern: "print", path: "." });
		await act(ws, ctx, "note_add", { text: "a.py prints twice", source: "a.py" });
		await act(ws, ctx, "app", { app: "tasks", input: "add print three times | a.py prints 3 lines" });
		await personActs(
			ws,
			{ type: "toolCall", id: "u", name: "app", arguments: { app: "tasks", input: "start t1" } },
			ctx,
		);
		recordStep(ws, 1, "thinking aloud", [{ name: "read", arguments: { path: "a.py" }, note: "w3: read" }]);

		assert.ok(isChatData(snapshotOf(ws, "chat")), "chat");
		assert.ok(isEditorData(snapshotOf(ws, "editor")), "editor");
		assert.ok(isTerminalData(snapshotOf(ws, "terminal")), "terminal");
		assert.ok(isNotesData(snapshotOf(ws, "notes")), "notes");
		assert.ok(isTasksData(snapshotOf(ws, "tasks")), "tasks");
		assert.ok(isBoardData(snapshotOf(ws, "board")), "board");
		assert.ok(isJournalData(snapshotOf(ws, "journal")), "journal");
		// Two files windows: the listing and the matches. Both are the files shape.
		for (const win of ws.windows.filter((entry) => entry.app === "files")) {
			assert.ok(isFilesData(getApp("files").snapshot?.(win, VIEW, ws)), `files ${win.title}`);
		}
		// The shapes do not overlap: a guard says no to another app's snapshot.
		assert.equal(isFilesData(snapshotOf(ws, "journal")), false, "journal read as files");
		assert.equal(isJournalData(snapshotOf(ws, "files")), false, "files read as journal");
		assert.equal(isTasksData(snapshotOf(ws, "notes")), false, "notes read as tasks");
		assert.equal(isBoardData(snapshotOf(ws, "tasks")), false, "the plan read as the board");
	});

	test("the chat's snapshot carries the whole conversation, and the person's turn is theirs", async () => {
		const { ws, ctx } = await fixture();
		personSays(ws, "hello", 0);
		await act(ws, ctx, "app", { app: "chat", input: "post hi there" });
		const data = shaped(snapshotOf(ws, "chat"), isChatData, "chat");
		assert.deepEqual(
			data.turns.map((turn) => [turn.who, turn.text]),
			[
				["user", "hello"],
				["agent", "hi there"],
			],
		);
	});

	test("the board's snapshot says who did what", async () => {
		const { ws, ctx } = await fixture();
		await act(ws, ctx, "app", { app: "board", input: "add by the agent" });
		await personActs(
			ws,
			{ type: "toolCall", id: "u", name: "app", arguments: { app: "board", input: "add by the person" } },
			ctx,
		);
		const data = shaped(snapshotOf(ws, "board"), isBoardData, "board");
		assert.deepEqual(
			data.items.map((item) => [item.id, item.by, item.acceptance]),
			[
				["b1", "agent", ""],
				["b2", "user", ""],
			],
		);
	});
});
