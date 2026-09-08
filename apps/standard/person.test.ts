/** The person acting on the world, app by app, and what the agent sees of it. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace, personActs } from "@umwelt/core/actions.ts";
import type { AppCtx } from "@umwelt/core/app.ts";
import { renderWorkspace } from "@umwelt/core/render.ts";
import { isSpeaking, personSays, transcript } from "@umwelt/core/roles.ts";
import { envStore } from "@umwelt/core/store.ts";
import type { Workspace, WorkspaceConfig } from "@umwelt/core/workspace.ts";
import { installStandardApps } from "./index.ts";

installStandardApps();

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function fixture(apps = ["chat", "files", "editor", "terminal", "notes", "tasks", "journal", "board"]) {
	const root = mkdtempSync(join(tmpdir(), "umwelt-person-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir);
	writeFileSync(join(workdir, "a.py"), "print(1)\n");
	const config: WorkspaceConfig = { provider: "faux", model: "faux", workdir, apps, order: "stable", retries: 0 };
	const ws = await bootstrapWorkspace("person", config, { store: envStore(root), cwd: workdir });
	const ctx: AppCtx = { workdir };
	return { ws, ctx };
}

const call = (name: string, args: Record<string, unknown>) => ({
	type: "toolCall" as const,
	id: "t",
	name,
	arguments: args,
});
const agent = (ws: Workspace, ctx: AppCtx, name: string, args: Record<string, unknown>) =>
	applyAction(ws, call(name, args), ctx);
const person = (ws: Workspace, ctx: AppCtx, name: string, args: Record<string, unknown>) =>
	personActs(ws, call(name, args), ctx);

describe("the person and the agent on one world", () => {
	test("a conversation: the person speaks, the agent answers, and the screen shows both", async () => {
		const { ws, ctx } = await fixture();
		personSays(ws, "what does a.py do?", 0);
		const said = await agent(ws, ctx, "app", { app: "chat", input: "post it prints 1" });
		assert.match(said.note, /sent/);
		assert.ok(isSpeaking(ws.data.config.apps, { name: "app", arguments: { app: "chat", input: "post it prints 1" } }));
		assert.deepEqual(
			transcript(ws).map((turn) => turn.who),
			["user", "agent"],
		);
		const screen = renderWorkspace(ws);
		assert.match(screen, /what does a\.py do\?/);
		assert.match(screen, /agent \(you\): it prints 1/);
	});

	test("the person closes a window the agent opened, and the agent's journal says so", async () => {
		const { ws, ctx } = await fixture();
		await agent(ws, ctx, "read", { path: "a.py" });
		const editor = ws.windows.find((win) => win.app === "editor");
		assert.ok(editor, "no editor window");
		const closed = await person(ws, ctx, "close", { target: editor.id });
		assert.match(closed.note, /closed/);
		assert.equal(
			ws.windows.some((win) => win.app === "editor"),
			false,
			"the window is still there",
		);
		assert.match(renderWorkspace(ws), /\[user\] close/, "the journal does not attribute the close");
	});

	test("the person cannot close what the agent cannot: the locked windows stay", async () => {
		const { ws, ctx } = await fixture();
		const tasks = ws.windows.find((win) => win.app === "tasks");
		assert.ok(tasks);
		const refused = await person(ws, ctx, "close", { target: tasks.id });
		assert.match(refused.note, /locked|cannot/i);
		assert.ok(ws.windows.some((win) => win.app === "tasks"));
	});

	test("the person adds a note; the agent reads it as a note it did not write", async () => {
		const { ws, ctx } = await fixture();
		await person(ws, ctx, "note_add", { text: "the deploy key is in 1Password", source: "me" });
		const screen = renderWorkspace(ws);
		assert.match(screen, /n1 .*1Password/);
		assert.match(screen, /\[user\] note_add/);
		// And the agent can build on it.
		const changed = await agent(ws, ctx, "note_update", {
			note: "n1",
			text: "the deploy key is in 1Password (vault: infra)",
		});
		assert.match(changed.note, /n1/);
		assert.match(renderWorkspace(ws), /vault: infra/);
	});

	test("the board is traded back and forth, each move attributed", async () => {
		const { ws, ctx } = await fixture();
		await person(ws, ctx, "app", { app: "board", input: "add rotate the token | old token is rejected" });
		await agent(ws, ctx, "app", { app: "board", input: "start b1" });
		await agent(ws, ctx, "app", { app: "board", input: "add tell the person | they said thanks" });
		await person(ws, ctx, "app", { app: "board", input: "done b1 checked, 401 now" });
		const screen = renderWorkspace(ws);
		assert.match(screen, /b1 ☑ rotate the token\s+✓ checked, 401 now\s+\[user\]/);
		assert.match(screen, /b2 ☐ tell the person\s+⊙ they said thanks/);
		const journal = screen.slice(screen.indexOf("s0.u1"));
		assert.match(journal, /\[user\] app/);
	});

	test("a person's action while nothing is on screen for it still lands", async () => {
		const { ws, ctx } = await fixture(["chat", "notes", "journal"]);
		const result = await person(ws, ctx, "app", { app: "board", input: "add x" });
		assert.match(result.note, /no app 'board'/, "an app that is not enabled quietly worked");
	});

	test("the agent's own tools are not the person's when the app has none for them", async () => {
		const { ws, ctx } = await fixture();
		const result = await person(ws, ctx, "app", { app: "editor", input: "open a.py" });
		assert.match(result.note, /takes no verbs/);
	});

	test("the agent's plan is its own: the person reads it, and has no way in", async () => {
		const { ws, ctx } = await fixture();
		await agent(ws, ctx, "task_add", { project: "p", text: "one", acceptance: "it holds" });
		const result = await person(ws, ctx, "app", { app: "tasks", input: "done t1" });
		assert.match(result.note, /takes no verbs/);
		assert.match(renderWorkspace(ws), /t1 ☐ one/);
	});
});
