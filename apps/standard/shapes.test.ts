/** Every app's snapshot is the shape its view draws.
 *
 * The view and the snapshot are two halves of one app, written in two files;
 * this is the seam between them. Each app is driven the way the agent drives
 * it, then asked for its snapshot, and the view's own guard has to say yes.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { isBoardData } from "@bottega/app-board/shape.ts";
import { isChatData } from "@bottega/app-chat/shape.ts";
import { isEditorData } from "@bottega/app-editor/shape.ts";
import { isFilesData } from "@bottega/app-files/shape.ts";
import { isJournalData } from "@bottega/app-journal/shape.ts";
import { isNotesData } from "@bottega/app-notes/shape.ts";
import { isTasksData } from "@bottega/app-tasks/shape.ts";
import { isTerminalData } from "@bottega/app-terminal/shape.ts";
import { recordStep } from "@bottega/core/actions.ts";
import { ctxOf, getApp, type View, type WindowState } from "@bottega/core/app.ts";
import { personSays } from "@bottega/core/roles.ts";
import type { Workspace } from "@bottega/core/workspace.ts";
import { act, fixture as base, person, windowOf } from "./testing.ts";

const VIEW: View = { from: 1, to: 50, total: 50, cost: 10 };

const fixture = () => base({ files: { "a.py": "print(1)\nprint(2)\n" } });

function snapshotOf(ws: Workspace, win: WindowState): unknown {
	return getApp(win.app).snapshot?.(win, { ...ctxOf(ws), view: VIEW });
}

/** The snapshot, once its view's guard has said yes to it. */
function shaped<T>(data: unknown, is: (value: unknown) => value is T, what: string): T {
	if (!is(data)) throw new assert.AssertionError({ message: `${what}'s snapshot is not the shape its view draws` });
	return data;
}

describe("each app's snapshot is what its view draws", () => {
	test("chat, files, editor, terminal, notes, tasks, board and journal, after a few actions", async () => {
		const { ws } = await fixture();
		personSays(ws, "make a.py print three times", 0);
		await act(ws, "chat_post", { text: "on it" });
		await act(ws, "read", { path: "a.py" });
		await act(ws, "sh", { command: "echo hi" });
		await act(ws, "grep", { pattern: "print", path: "." });
		await act(ws, "notes_add", { text: "a.py prints twice", source: "a.py" });
		await act(ws, "tasks_add", { text: "print three times", acceptance: "a.py prints 3 lines" });
		await person(ws, "tasks_set", { id: "t1", status: "doing" });
		await recordStep(ws, 1, "thinking aloud", [{ name: "read", arguments: { path: "a.py" }, note: "w3: read" }]);

		const of = (app: string) => snapshotOf(ws, windowOf(ws, app));
		assert.ok(isChatData(of("chat")), "chat");
		assert.ok(isEditorData(of("editor")), "editor");
		assert.ok(isTerminalData(of("terminal")), "terminal");
		assert.ok(isNotesData(of("notes")), "notes");
		assert.ok(isTasksData(of("tasks")), "tasks");
		assert.ok(isBoardData(of("board")), "board");
		assert.ok(isJournalData(of("journal")), "journal");
		// Two files windows: the listing and the matches. Both are the files shape.
		for (const win of ws.windows.filter((entry) => entry.app === "files")) {
			assert.ok(isFilesData(snapshotOf(ws, win)), `files ${win.title}`);
		}
		// The shapes do not overlap: a guard says no to another app's snapshot.
		assert.equal(isFilesData(of("journal")), false, "journal read as files");
		assert.equal(isJournalData(of("files")), false, "files read as journal");
		assert.equal(isTasksData(of("notes")), false, "notes read as tasks");
	});

	test("the plan and the board are one shape, told apart by app id, which is how the page finds a view", async () => {
		const { ws } = await fixture();
		await act(ws, "tasks_add", { text: "print three times", acceptance: "a.py prints 3 lines" });
		await person(ws, "tasks_set", { id: "t1", status: "doing" });
		// Both are the tracker over a backend, so the board's guard says yes to the
		// plan's snapshot and the plan's to the board's. Nothing in the data says
		// which is which; the window's `app` does, and `views.ts` keys on it —
		// which is how the board gets its panel and the plan does not.
		const plan = shaped(snapshotOf(ws, windowOf(ws, "tasks")), isTasksData, "tasks");
		assert.ok(isBoardData(plan), "the plan is the tracker's shape");
		assert.ok(isTasksData(snapshotOf(ws, windowOf(ws, "board"))), "and so is the board");
		assert.deepEqual(
			plan.items.map((item) => [item.id, item.status, item.by, item.acceptance]),
			[["t1", "doing", "user", "a.py prints 3 lines"]],
		);
	});

	test("the chat's snapshot carries the whole conversation, and the person's turn is theirs", async () => {
		const { ws } = await fixture();
		personSays(ws, "hello", 0);
		await act(ws, "chat_post", { text: "hi there" });
		const data = shaped(snapshotOf(ws, windowOf(ws, "chat")), isChatData, "chat");
		assert.deepEqual(
			data.turns.map((turn) => [turn.who, turn.text]),
			[
				["user", "hello"],
				["agent", "hi there"],
			],
		);
	});

	test("the board's snapshot says who did what", async () => {
		const { ws } = await fixture();
		await act(ws, "board_add", { text: "by the agent" });
		await person(ws, "board_add", { text: "by the person" });
		const data = shaped(snapshotOf(ws, windowOf(ws, "board")), isBoardData, "board");
		assert.deepEqual(
			data.items.map((item) => [item.id, item.by, item.acceptance]),
			[
				["b1", "agent", ""],
				["b2", "user", ""],
			],
		);
	});
});
