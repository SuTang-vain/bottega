/** The terminal's timeout has to end the call, not just the process.
 *
 *     node --test src/terminal.test.ts
 *
 * A command that starts something and leaves it running — a server, a watcher —
 * is ordinary agent behaviour, and it used to cost the whole run: killing bash
 * left the grandchild holding the pipe, `close` never fired, and the step waited
 * forever. On kv-store-grpc that burned 28 of a 30-minute budget in one call.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, openWindow } from "./actions.ts";
import type { AppCtx } from "./apps/index.ts";
import { Workspace, type WorkspaceConfig } from "./workspace.ts";

const roots: string[] = [];

async function fixture(): Promise<{ ws: Workspace; ctx: AppCtx }> {
	const root = mkdtempSync(join(tmpdir(), "viewport-sh-"));
	roots.push(root);
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir: root,
		apps: ["terminal"],
		order: "stable",
		retries: 0,
	};
	const ws = Workspace.create("sh", config, root);
	const ctx: AppCtx = { workdir: root };
	return { ws, ctx };
}

/** The window the last command ran in — there is one per command. */
function lastTerminal(ws: Workspace) {
	const all = ws.windows.filter((win) => win.app === "terminal");
	return all[all.length - 1];
}

async function sh(ws: Workspace, ctx: AppCtx, command: string, timeout?: number): Promise<string> {
	const args: Record<string, unknown> = { command };
	if (timeout !== undefined) args.timeout_seconds = timeout;
	const result = await applyAction(ws, { type: "toolCall", id: "t", name: "sh", arguments: args }, ctx);
	return result.note;
}

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("sh", () => {
	test("a directory that goes away does not take the shell with it", async () => {
		const { ws, ctx } = await fixture();
		// `cd` somewhere, then delete it — ordinary agent behaviour, and it used to
		// end the run: the check ran when the window opened, so the very command
		// that would have escaped the missing directory never got to start. On
		// configure-git-webserver that cost four steps, and it only recovered
		// because the agent thought to close the windows holding the stale path.
		await sh(ws, ctx, "mkdir -p gone && cd gone");
		await sh(ws, ctx, "cd .. && rm -rf gone");
		const note = await sh(ws, ctx, "pwd");
		assert.match(note, /exit 0/, `the shell did not recover: ${note}`);
	});

	test("but a directory the agent names by hand is checked", async () => {
		const { ws, ctx } = await fixture();
		await assert.rejects(() => openWindow(ws, "terminal", "/no/such/place", ctx), /not a directory/);
	});

	test("`set -x` does not corrupt the working directory", async () => {
		const { ws, ctx } = await fixture();
		// Bash traces the `printf` this appends, and that trace contains the marker
		// mid-line. Finding it anywhere in the text made the directory
		// `/tmp\n+ exit 0`, and then every command after this one failed for the
		// rest of the run — measured on configure-git-webserver, which viewport has
		// never passed.
		await sh(ws, ctx, "set -x\necho hello");
		const after = await sh(ws, ctx, "pwd");
		assert.match(after, /exit 0/, `a traced command broke the shell: ${after}`);
		const win = lastTerminal(ws);
		assert.ok(win);
		assert.doesNotMatch(String(win.state.cwd ?? ""), /\n/, "the recorded directory has a newline in it");
	});

	test("returns at the timeout even when a child outlives the shell", async () => {
		const { ws, ctx } = await fixture();
		const started = Date.now();
		// `sleep` inherits stdout and survives a kill aimed at bash alone, so the
		// stream stays open and `close` never arrives. The call must end anyway.
		const note = await sh(ws, ctx, "sleep 300 & echo started; wait", 3);
		const elapsed = (Date.now() - started) / 1000;

		assert.ok(elapsed < 20, `waited ${elapsed.toFixed(1)}s instead of timing out at 3s`);
		assert.match(note, /exit 124/);
	});

	test("the killed command says so on screen", async () => {
		const { ws, ctx } = await fixture();
		await sh(ws, ctx, "sleep 300 & echo started; wait", 3);
		const terminal = lastTerminal(ws);
		assert.ok(terminal);
		assert.match(terminal.lines.join("\n"), /killed after 3s/);
	});

	test("an ordinary command is unaffected", async () => {
		const { ws, ctx } = await fixture();
		assert.match(await sh(ws, ctx, "echo hello", 10), /exit 0/);
	});

	test("a failing command still reports its status, and `cd` still takes effect", async () => {
		const { ws, ctx } = await fixture();
		assert.match(await sh(ws, ctx, "false", 10), /exit 1/);
		await sh(ws, ctx, "mkdir -p sub && cd sub", 10);
		assert.match(await sh(ws, ctx, "basename $PWD", 10), /exit 0/);
		const terminal = lastTerminal(ws);
		assert.match(terminal?.lines.join("\n") ?? "", /sub/);
	});
});
