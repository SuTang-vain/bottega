/** The person acting on the world, app by app, and what the agent sees of it.
 *
 * There is one door. Every verb of every enabled app is the person's as much
 * as the agent's, and what tells the two apart is only who is recorded as
 * having done it: on the screen, in the journal, and on the item itself.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { AGENT } from "@bottega/app-chat/index.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import { isSpeaking, personSays, transcript } from "@bottega/core/roles.ts";
import { act as agent, fixture as base, block, type FixtureOptions, person, windowOf } from "./testing.ts";

const fixture = (options: FixtureOptions = {}) => base({ files: { "a.py": "print(1)\n" }, ...options });

describe("the person and the agent on one world", () => {
	test("a conversation: the person speaks, the agent answers, and the screen shows both", async () => {
		const { ws } = await fixture();
		personSays(ws, "what does a.py do?", 0);
		const said = await agent(ws, "chat_post", { text: "it prints 1" });
		assert.match(said, /sent/);
		assert.ok(isSpeaking(ws.data.config.apps, { name: "chat_post", arguments: { text: "it prints 1" } }));
		assert.deepEqual(
			transcript(ws).map((turn) => turn.who),
			["user", "agent"],
		);
		const screen = renderWorkspace(ws);
		assert.match(screen, /what does a\.py do\?/);
		assert.ok(screen.includes(`${AGENT}: it prints 1`), screen);
	});

	test("the person closes a window the agent opened, and the agent's journal says so", async () => {
		const { ws } = await fixture();
		await agent(ws, "read", { path: "a.py" });
		const editor = windowOf(ws, "editor");
		const closed = await person(ws, "close", { target: editor.id });
		assert.match(closed, /closed/);
		assert.equal(
			ws.windows.some((win) => win.app === "editor"),
			false,
			"the window is still there",
		);
		assert.match(renderWorkspace(ws), /\[user\] close/, "the journal does not attribute the close");
	});

	test("the person cannot close what the agent cannot: the locked windows stay", async () => {
		const { ws } = await fixture();
		const tasks = windowOf(ws, "tasks");
		const refused = await person(ws, "close", { target: tasks.id });
		assert.match(refused, /locked|cannot/i);
		assert.ok(ws.windows.some((win) => win.app === "tasks"));
	});

	test("the person adds a note; the agent reads it as a note it did not write", async () => {
		const { ws } = await fixture();
		await person(ws, "notes_add", { text: "the deploy key is in 1Password", source: "me" });
		const screen = renderWorkspace(ws);
		assert.match(screen, /n1 .*1Password/);
		assert.match(screen, /\[user\] notes_add/);
		// And the agent can build on it.
		const changed = await agent(ws, "notes_update", {
			note: "n1",
			text: "the deploy key is in 1Password (vault: infra)",
		});
		assert.match(changed, /n1/);
		assert.match(renderWorkspace(ws), /vault: infra/);
	});

	test("the board is traded back and forth, each move attributed", async () => {
		const { ws } = await fixture();
		await person(ws, "board_add", { text: "rotate the token", acceptance: "old token is rejected" });
		await agent(ws, "board_set", { id: "b1", status: "doing" });
		await agent(ws, "board_add", { text: "tell the person", acceptance: "they said thanks" });
		await person(ws, "board_set", { id: "b1", status: "done", note: "checked, 401 now" });
		const screen = renderWorkspace(ws);
		assert.match(screen, /b1 ☑ rotate the token\s+✓ checked, 401 now\s+\[user\]/);
		assert.match(screen, /b2 ☐ tell the person\s+⊙ they said thanks/);
		const journal = screen.slice(screen.indexOf("s0.u1"));
		assert.match(journal, /\[user\] board_add/);
	});

	test("an app that is not enabled is not there for the person either", async () => {
		const { ws } = await fixture({ apps: ["chat", "notes", "journal"] });
		const result = await person(ws, "board_add", { text: "x" });
		assert.match(result, /unknown action 'board_add'/, "an app that is not enabled quietly worked");
	});

	test("the person reads a file through the same tool the agent has, and the journal says who did", async () => {
		const { ws } = await fixture();
		const read = await person(ws, "read", { path: "a.py" });
		assert.match(read, /read a\.py/);
		const screen = renderWorkspace(ws);
		assert.match(block(screen, windowOf(ws, "editor").id), /print\(1\)/);
		assert.match(screen, /\[user\] read\(path=a\.py\)/);
	});

	test("the person's action on the plan is recorded as theirs", async () => {
		const { ws } = await fixture();
		await agent(ws, "tasks_add", { text: "one", acceptance: "it holds" });
		const done = await person(ws, "tasks_set", { id: "t1", status: "done", note: "held" });
		assert.match(done, /t1 done — held \(by the person\)/);
		const screen = renderWorkspace(ws);
		assert.match(screen, /t1 ☑ one\s+✓ held\s+\[user\]/);
		assert.match(screen, /\[user\] tasks_set/);
	});
});
