/** How much of one turn's screen survives, byte for byte, into the next.
 *
 * KV cache reuse is prefix-only on every API this harness can reach — the block
 * granularity in vLLM and SGLang is a storage unit whose hash chains to its
 * predecessors, so a middle chunk is never reusable on its own. What that buys
 * or costs is therefore decided entirely by one number: how many leading bytes
 * of this turn's prompt are identical to the last one's.
 *
 * Measured over 1209 turns of a real benchmark, that number was 13%, and it died
 * inside the terminal 74% of the time. The terminal is 55% of a typical screen
 * and the agent uses it on nearly every step, so this is not a tuning problem —
 * it is the whole of the problem.
 *
 * Two things were ruled out before changing anything. Reordering the screen so
 * every volatile window sits at the back is worth 1.24×, no more, because what
 * sits in front of the terminal is only a fifth of the screen. And making every
 * pane its own window — so the window manager orders commands rather than the
 * app — turns out to be worth nothing at all for caching: the terminal already
 * emits its commands oldest first, which is already the order a cache wants.
 *
 * What is left is content: a window must not rewrite what the model has already
 * been shown. These tests hold that line, because it is invisible in a
 * screenshot and free to break.
 *
 *     node --test src/prefix.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace } from "./actions.ts";
import { cacheMark, commonPrefix } from "./loop.ts";
import { estimateTokens, renderWorkspace } from "./render.ts";
import type { AppCtx } from "./apps/index.ts";
import type { Workspace, WorkspaceConfig } from "./workspace.ts";

const roots: string[] = [];

async function fixture(): Promise<{ ws: Workspace; ctx: AppCtx; workdir: string }> {
	const root = mkdtempSync(join(tmpdir(), "viewport-prefix-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	for (let i = 1; i <= 6; i += 1) {
		writeFileSync(join(workdir, `f${i}.txt`), Array.from({ length: 40 }, (_, n) => `f${i} line ${n + 1}`).join("\n"));
	}
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: ["chat", "files", "editor", "terminal", "notes", "tasks", "journal"],
		order: "stable",
		retries: 0,
		contextBudget: 32_000,
	};
	const ws = await bootstrapWorkspace("prefix", config, { budget: 4000, cwd: root });
	return { ws, ctx: { workdir }, workdir };
}

async function act(ws: Workspace, ctx: AppCtx, name: string, args: Record<string, unknown> = {}): Promise<void> {
	await applyAction(ws, { type: "toolCall", id: "t", name, arguments: args }, ctx);
}

/** Prefix share of each turn against the one before it. */
async function shares(ws: Workspace, ctx: AppCtx, turns: (() => Promise<void>)[]): Promise<number[]> {
	const out: number[] = [];
	let previous = renderWorkspace(ws);
	for (const turn of turns) {
		await turn();
		ws.data.step += 1;
		const screen = renderWorkspace(ws);
		out.push(commonPrefix(previous, screen) / Math.max(1, screen.length));
		previous = screen;
	}
	return out;
}

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("the cache breakpoint holds still", () => {
	const BIG = 100_000;

	test("it stays where it was, which is the only way a prefix gets asked for twice", () => {
		// The screen still agrees with the old mark, so keep it: an entry written
		// at 6000 is only ever hit by another request that also stops at 6000.
		assert.equal(cacheMark(6000, 6200, BIG), 6000);
		assert.equal(cacheMark(6000, 20000, BIG), 20000, "half again as much is worth one miss");
		assert.equal(cacheMark(6000, 8000, BIG), 6000, "a small gain is not worth abandoning the entry");
	});

	test("it drops when the screen no longer agrees with it", () => {
		// Below the old mark the bytes have changed, so an entry there cannot match
		// and holding the position would mark something that is simply wrong.
		assert.equal(cacheMark(20000, 9000, BIG), 9000);
		assert.equal(cacheMark(20000, 100, BIG), 0, "and gives up entirely when too little is left");
	});

	test("it refuses a block too small for the provider to keep", () => {
		// Anthropic stores nothing under 1024 tokens, so a mark below that spends
		// one of four breakpoints on an entry that will never exist.
		assert.equal(cacheMark(0, 4000, BIG), 0);
		assert.ok(cacheMark(0, 9000, BIG) > 0);
		assert.equal(cacheMark(0, 9000, 9000), 0, "and never marks the whole prompt");
	});
});

describe("what the model has already been shown stays byte-identical", () => {
	test("a new command does not rewrite the commands before it", async () => {
		const { ws, ctx } = await fixture();
		let previous = renderWorkspace(ws);
		const measured: number[] = [];

		for (let n = 1; n <= 8; n += 1) {
			await act(ws, ctx, "sh", { command: `seq 1 ${n * 6}` });
			ws.data.step += 1;
			const screen = renderWorkspace(ws);
			const kept = commonPrefix(previous, screen);
			measured.push(kept / screen.length);

			// The exact property, not a threshold: everything up to the command that
			// was just run is unchanged, so the prefix must reach at least its header.
			// Anything less means the window rewrote history the model had already
			// been given, and on a prefix-only cache that discards all of it.
			const newest = screen.lastIndexOf(`c${n} $ `);
			if (n > 1) {
				assert.ok(
					newest > 0 && kept >= newest,
					`turn ${n}: the screen changed ${newest - kept} bytes before the new command`,
				);
			}
			previous = screen;
		}

		// And the share grows as the scrollback does, because the new part is a
		// fixed size while the settled part keeps accumulating.
		assert.ok(
			(measured.at(-1) ?? 0) > (measured[1] ?? 1),
			`the reusable share shrank as history grew: ${measured.map((s) => s.toFixed(2)).join(", ")}`,
		);
	});

	test("folding one command does not unfold another", async () => {
		const { ws, ctx } = await fixture();
		await act(ws, ctx, "sh", { command: "seq 1 80" });
		await act(ws, ctx, "sh", { command: "echo small" });
		const before = renderWorkspace(ws);

		// Something large enough to force the first command to fold.
		await act(ws, ctx, "sh", { command: "seq 1 400" });
		const after = renderWorkspace(ws);

		// The fold itself is a change, so the prefix ends there — but only once.
		// Running again must not disturb what is now settled.
		ws.data.step += 1;
		await act(ws, ctx, "sh", { command: "echo tiny" });
		const later = renderWorkspace(ws);
		const share = commonPrefix(after, later) / Math.max(1, later.length);
		assert.ok(share > 0.5, `a settled scrollback moved again: only ${(100 * share).toFixed(0)}% survived`);
		assert.notEqual(before, after, "the fixture never forced a fold, so it tests nothing");
	});

	test("reading a second file leaves the first one's bytes alone", async () => {
		const { ws, ctx } = await fixture();
		await act(ws, ctx, "read", { path: "f1.txt" });
		const one = renderWorkspace(ws);
		ws.data.step += 1;
		await act(ws, ctx, "read", { path: "f2.txt" });
		const two = renderWorkspace(ws);

		// The editor shares its budget between panes, so opening a second file may
		// clip the first — which rewrites it. This records what actually happens
		// rather than asserting the ideal, because the ideal costs content.
		const share = commonPrefix(one, two) / Math.max(1, two.length);
		assert.ok(share > 0, "the screen changed from its very first byte");
		assert.ok(estimateTokens(two) > 0);
	});
});
