/** The board: worked on by both sides, kept with the project. */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace, personActs } from "@umwelt/core/actions.ts";
import { type AppCtx, projectDirOf } from "@umwelt/core/app.ts";
import { renderWorkspace } from "@umwelt/core/render.ts";
import { envStore } from "@umwelt/core/store.ts";
import { Workspace, type WorkspaceConfig } from "@umwelt/core/workspace.ts";
import { installStandardApps } from "./index.ts";

installStandardApps();

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function session(root: string, workdir: string, name: string) {
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: ["chat", "board", "journal"],
		order: "stable",
		retries: 0,
	};
	const ws = await bootstrapWorkspace(name, config, { store: envStore(root), cwd: workdir });
	const ctx: AppCtx = { workdir };
	return { ws, ctx };
}

const call = (input: string) => ({
	type: "toolCall" as const,
	id: "t",
	name: "app",
	arguments: { app: "board", input },
});

describe("the board", () => {
	test("both sides act on it, each attributed, and the agent's screen shows who", async () => {
		const root = mkdtempSync(join(tmpdir(), "umwelt-board-"));
		roots.push(root);
		const workdir = join(root, "project");
		mkdirSync(workdir);
		const { ws, ctx } = await session(root, workdir, "one");

		const added = await personActs(ws, call('add "ship the migration"'), ctx);
		assert.match(added.note, /b1 added.*by the person/);
		const done = await applyAction(ws, call("done b1 ran in 40s"), ctx);
		assert.match(done.note, /b1 done — ran in 40s/);
		assert.doesNotMatch(done.note, /by the person/);

		const screen = renderWorkspace(ws);
		assert.match(screen, /b1 ☑ ship the migration\s+✓ ran in 40s/);
		assert.match(screen, /\[user\] app/, "the journal does not say the person added it");

		const board = ws.windows.find((win) => win.app === "board");
		assert.ok(board, "no board window");
		assert.equal(board.locked, true, "the agent could close the shared board");
	});

	test("it is kept with the project: a second session in the same directory opens onto the same board", async () => {
		const root = mkdtempSync(join(tmpdir(), "umwelt-board-"));
		roots.push(root);
		const workdir = join(root, "project");
		mkdirSync(workdir);
		const first = await session(root, workdir, "one");
		await applyAction(first.ws, call('add "first"'), first.ctx);
		assert.ok(
			existsSync(join(projectDirOf(first.ws), "board.json")),
			"the board is not where the project's things are kept",
		);

		const second = await session(root, workdir, "two");
		const listed = await applyAction(second.ws, call("list"), second.ctx);
		assert.match(listed.note, /1 item\(s\)/);
		assert.match(renderWorkspace(second.ws), /b1 ☐ first/);
		assert.equal(Workspace.sessions(second.ws.store, workdir).length, 2);
	});

	test("a wrong id and a wrong verb are errors in the board's own window", async () => {
		const root = mkdtempSync(join(tmpdir(), "umwelt-board-"));
		roots.push(root);
		const workdir = join(root, "project");
		mkdirSync(workdir);
		const { ws, ctx } = await session(root, workdir, "one");
		const missing = await applyAction(ws, call("done b9"), ctx);
		assert.match(missing.note, /no item 'b9'/);
		const verb = await applyAction(ws, call("yell b1"), ctx);
		assert.match(verb.note, /no verb 'yell'/);
	});
});
