/** The board: worked on by both sides, kept with the project. */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { newSession } from "@bottega/core/actions.ts";
import { projectDirOf } from "@bottega/core/app.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import { Workspace } from "@bottega/core/workspace.ts";
import { act, block, fixture, person, windowOf } from "./testing.ts";

const APPS = ["chat", "board", "journal"];

describe("board", () => {
	test("both sides act on it, each attributed, and the agent's screen shows who", async () => {
		const { ws } = await fixture({ apps: APPS });

		const added = await person(ws, "board_add", { text: "ship the migration" });
		assert.match(added, /b1 added.*by the person/);
		const done = await act(ws, "board_set", { id: "b1", status: "done", note: "ran in 40s" });
		assert.match(done, /b1 done — ran in 40s/);
		assert.doesNotMatch(done, /by the person/);

		const screen = renderWorkspace(ws);
		assert.match(screen, /b1 ☑ ship the migration\s+✓ ran in 40s/);
		assert.match(screen, /\[user\] board_add/, "the journal does not say the person added it");

		assert.equal(windowOf(ws, "board").locked, true, "the agent could close the shared plan");
	});

	test("it is kept with the project: a second session in the same directory opens onto the same plan", async () => {
		const { ws: first, workdir } = await fixture({ apps: APPS });
		await act(first, "board_add", { text: "first" });
		assert.ok(
			existsSync(join(projectDirOf(first), "board.json")),
			"the plan is not where the project's things are kept",
		);

		const second = await newSession(first);
		const listed = await act(second, "board_list");
		assert.match(listed, /1 item\(s\)/);
		assert.match(renderWorkspace(second), /b1 ☐ first/);
		assert.equal(Workspace.sessions(second.store, workdir).length, 2);
	});

	test("a wrong id is an error in the app's own window, and a verb it lacks is no tool at all", async () => {
		const { ws } = await fixture({ apps: APPS });
		const missing = await act(ws, "board_set", { id: "b9", status: "done" });
		assert.match(missing, /no item 'b9'/);
		assert.match(block(renderWorkspace(ws), windowOf(ws, "board").id), /\[error\] board_set: no item 'b9'/);
		// Every verb is a tool of its own, so a verb the board does not have is not
		// a call that reaches the board: core refuses it before any app is asked.
		const verb = await act(ws, "board_yell", { id: "b1" });
		assert.match(verb, /unknown action 'board_yell'/);
	});
});
