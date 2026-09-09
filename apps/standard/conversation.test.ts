/** The conversation store: append-only, and the window is a view of it.
 *
 * These are the properties the move was made for, so they are the ones that have
 * to keep holding: a message costs one line and rewrites nothing, a session that
 * predates the log does not lose what was said, and a read never writes.
 *
 *     node --test src/conversation.test.ts
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { append, conversation } from "@umwelt/app-chat/log.ts";
import { applyAction, bootstrapWorkspace } from "@umwelt/core/actions.ts";
import { renderWorkspace } from "@umwelt/core/render.ts";
import { personSays } from "@umwelt/core/roles.ts";
import { envStore } from "@umwelt/core/store.ts";
import { Workspace, type WorkspaceConfig } from "@umwelt/core/workspace.ts";
import { installStandardApps } from "./index.ts";

installStandardApps();

const roots: string[] = [];

async function fixture(): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "blit-conv-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: ["chat", "journal"],
		order: "stable",
		retries: 0,
	};
	return await bootstrapWorkspace(`conv-${roots.length}`, config, { store: envStore(root), cwd: root });
}

const logOf = (ws: Workspace) => join(ws.root, "conversation.jsonl");

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("the conversation store", () => {
	test("a message costs one appended line and rewrites nothing before it", async () => {
		const ws = await fixture();
		personSays(ws, "first", 1);
		const afterOne = readFileSync(logOf(ws), "utf8");
		append(ws, "agent", "second", 1);
		const afterTwo = readFileSync(logOf(ws), "utf8");
		// The whole point of the move: what was written stays written, byte for byte.
		assert.ok(afterTwo.startsWith(afterOne), "an append must not rewrite the lines before it");
		assert.equal(afterTwo.trimEnd().split("\n").length, 2);
	});

	test("ids keep counting across a reopen, because they count the log", async () => {
		const ws = await fixture();
		personSays(ws, "one", 1);
		append(ws, "agent", "two", 1);
		ws.save();
		const again = Workspace.open(ws.store, ws.name, join(ws.data.config.workdir, ".."));
		assert.deepEqual(
			conversation(again).map((turn) => turn.id),
			["m1", "m2"],
		);
		append(again, "user", "three", 2);
		assert.equal(conversation(again).at(-1)?.id, "m3");
	});

	test("reading never creates the log", async () => {
		const ws = await fixture();
		assert.deepEqual(conversation(ws), []);
		assert.equal(existsSync(logOf(ws)), false, "`blit list` opens every session in a project to read one line");
	});

	test("a torn last line loses itself and nothing else", async () => {
		const ws = await fixture();
		personSays(ws, "survives", 1);
		// A process killed mid-append. The bytes before it are still a record.
		writeFileSync(logOf(ws), `${readFileSync(logOf(ws), "utf8")}{"id":"m2","who":"ag`);
		assert.deepEqual(
			conversation(ws).map((turn) => turn.text),
			["survives"],
		);
	});

	test("the window is a rendering of the log, not the place it is kept", async () => {
		const ws = await fixture();
		const ctx = { workdir: ws.data.config.workdir };
		await applyAction(
			ws,
			{ type: "toolCall", id: "t", name: "app", arguments: { app: "chat", input: "post on it" } },
			ctx,
		);
		personSays(ws, "and you?", 1);
		const screen = renderWorkspace(ws);
		assert.match(screen, /agent \(you\): on it/);
		assert.match(screen, /user: and you\?/);
	});

	test("the workspace file stops growing with the conversation", async () => {
		const ws = await fixture();
		const long = "x".repeat(2_000);
		// Well past what the window can ever render, so the tail is doing the work.
		for (let n = 0; n < 60; n += 1)
			append(ws, n % 2 ? "agent" : "user", `turn-${String(n).padStart(3, "0")} ${long}`, n);
		const chat = ws.windows.find((win) => win.app === "chat");
		assert.ok(chat);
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
		assert.match(screen, /⋯ earlier messages before \[1\] — `find` reaches them/);
	});
});
