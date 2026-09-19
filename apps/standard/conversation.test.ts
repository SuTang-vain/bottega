/** The conversation store: append-only, and the window is a view of it.
 *
 * These are the properties the move was made for, so they are the ones that have
 * to keep holding: a message costs one line and rewrites nothing, a session that
 * predates the log does not lose what was said, and a read never writes.
 *
 *     node --test conversation.test.ts
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { AGENT } from "@bottega/app-chat/index.ts";
import { append, conversation } from "@bottega/app-chat/log.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import { personSays } from "@bottega/core/roles.ts";
import { Workspace } from "@bottega/core/workspace.ts";
import { act, fixture, windowOf } from "./testing.ts";

const APPS = ["chat", "journal"];

const logOf = (ws: Workspace) => join(ws.root, "conversation.jsonl");

describe("the conversation store", () => {
	test("a message costs one appended line and rewrites nothing before it", async () => {
		const { ws } = await fixture({ apps: APPS });
		personSays(ws, "first", 1);
		const afterOne = readFileSync(logOf(ws), "utf8");
		append(ws, "agent", "second", 1);
		const afterTwo = readFileSync(logOf(ws), "utf8");
		// The whole point of the move: what was written stays written, byte for byte.
		assert.ok(afterTwo.startsWith(afterOne), "an append must not rewrite the lines before it");
		assert.equal(afterTwo.trimEnd().split("\n").length, 2);
	});

	test("ids keep counting across a reopen, because they count the log", async () => {
		const { ws, workdir } = await fixture({ apps: APPS });
		personSays(ws, "one", 1);
		append(ws, "agent", "two", 1);
		ws.save();
		const again = Workspace.open(ws.store, ws.name, workdir);
		assert.deepEqual(
			conversation(again).map((turn) => turn.id),
			["m1", "m2"],
		);
		append(again, "user", "three", 2);
		assert.equal(conversation(again).at(-1)?.id, "m3");
	});

	test("reading never creates the log", async () => {
		const { ws } = await fixture({ apps: APPS });
		assert.deepEqual(conversation(ws), []);
		assert.equal(existsSync(logOf(ws)), false, "`bottega list` opens every session in a project to read one line");
	});

	test("a torn last line loses itself and nothing else", async () => {
		const { ws } = await fixture({ apps: APPS });
		personSays(ws, "survives", 1);
		// A process killed mid-append. The bytes before it are still a record.
		writeFileSync(logOf(ws), `${readFileSync(logOf(ws), "utf8")}{"id":"m2","who":"ag`);
		assert.deepEqual(
			conversation(ws).map((turn) => turn.text),
			["survives"],
		);
	});

	test("the window is a rendering of the log, not the place it is kept", async () => {
		const { ws } = await fixture({ apps: APPS });
		await act(ws, "chat_post", { text: "on it" });
		personSays(ws, "and you?", 1);
		const screen = renderWorkspace(ws);
		assert.ok(screen.includes(`${AGENT}: on it`), screen);
		assert.match(screen, /user: and you\?/);
	});

	test("the workspace file stops growing with the conversation", async () => {
		const { ws } = await fixture({ apps: APPS });
		const long = "x".repeat(2_000);
		// Well past what the window can ever render, so the tail is doing the work.
		for (let n = 0; n < 60; n += 1)
			append(ws, n % 2 ? "agent" : "user", `turn-${String(n).padStart(3, "0")} ${long}`, n);
		windowOf(ws, "chat");
		personSays(ws, "the latest thing anyone said", 61);
		ws.save();

		const saved = readFileSync(ws.dataPath, "utf8");
		const log = readFileSync(logOf(ws), "utf8");
		assert.ok(log.includes("turn-000"), "the log keeps everything — that is what it is for");
		assert.ok(!saved.includes("turn-000"), "and the workspace file must not keep a second copy of it");
		// Bounded, not merely smaller: the buffer holds about what the window could
		// be asked to show and no more, however long the conversation runs.
		assert.ok(saved.length < log.length, `workspace.json ${saved.length} vs log ${log.length}`);

		const screen = renderWorkspace(ws);
		assert.match(screen, /the latest thing anyone said/);
		// And the agent is told the conversation starts in the middle, rather than
		// being left to think it started there.
		assert.match(screen, /⋯ earlier messages before \[1\] — `chat_find` reaches them/);
	});
});
