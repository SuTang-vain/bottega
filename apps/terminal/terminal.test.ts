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
import { applyAction, openWindow } from "@umwelt/core/actions.ts";
import type { AppCtx } from "@umwelt/core/app.ts";
import { registerApps } from "@umwelt/core/app.ts";
import { Workspace, type WorkspaceConfig } from "@umwelt/core/workspace.ts";
import { terminal } from "./index.ts";

registerApps(terminal);

const roots: string[] = [];

// Sessions live under a home directory, and a test's must not be the person's:
// without this every temporary workspace leaves a project directory behind in
// ~/.blit, and a suite that has run a few hundred times leaves a few hundred.
process.env.BLIT_HOME = mkdtempSync(join(tmpdir(), "blit-home-"));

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
	test("a directory that goes away cannot take anything with it", async () => {
		const { ws, ctx } = await fixture();
		// `cd` somewhere and delete it — ordinary agent behaviour, and it used to
		// end the run, because the next command inherited the dead path and the
		// check ran before the command that would have escaped it. Nothing is
		// inherited now, so there is nothing to go stale.
		await sh(ws, ctx, "mkdir -p gone && cd gone");
		await sh(ws, ctx, "rm -rf gone");
		const note = await sh(ws, ctx, "pwd");
		assert.match(note, /exit 0/, `a deleted directory reached the next command: ${note}`);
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

	test("a failing command still reports its status", async () => {
		const { ws, ctx } = await fixture();
		assert.match(await sh(ws, ctx, "false", 10), /exit 1/);
	});

	test("`cd` reaches the rest of its own command and nothing after it", async () => {
		const { ws, ctx } = await fixture();
		// One command, so the `cd` is in effect for the `basename` beside it.
		assert.match(await sh(ws, ctx, "mkdir -p sub && cd sub && basename $PWD", 10), /exit 0/);
		assert.match(lastTerminal(ws)?.lines.join("\n") ?? "", /sub/);

		// A separate command, so it is not.
		await sh(ws, ctx, "basename $PWD", 10);
		assert.doesNotMatch(lastTerminal(ws)?.lines.join("\n") ?? "", /^sub$/m, "a `cd` carried past its own command");
	});
});
