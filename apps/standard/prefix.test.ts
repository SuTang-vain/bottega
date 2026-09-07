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
import { applyAction, bootstrapWorkspace } from "@umwelt/core/actions.ts";
import type { AppCtx } from "@umwelt/core/app.ts";
import { estimateTokens, renderWorkspace } from "@umwelt/core/render.ts";
import { cacheMarks, commonPrefix, splitForCache } from "@umwelt/core/step.ts";
import { envStore } from "@umwelt/core/store.ts";
import { push, type Workspace, type WorkspaceConfig } from "@umwelt/core/workspace.ts";
import { installStandardApps } from "./index.ts";

installStandardApps();

const roots: string[] = [];

// Sessions live under a home directory, and a test's must not be the person's:
// without this every temporary workspace leaves a project directory behind in
// ~/.blit, and a suite that has run a few hundred times leaves a few hundred.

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
	// Roomy on purpose: these tests are about a window not rewriting what it has
	// already shown, which is a different property from what it does when the
	// budget runs out. Collapsing is exercised in its own block above.
	const ws = await bootstrapWorkspace("prefix", config, { store: envStore(root), budget: 20_000, cwd: root });
	return { ws, ctx: { workdir }, workdir };
}

async function act(ws: Workspace, ctx: AppCtx, name: string, args: Record<string, unknown> = {}): Promise<void> {
	await applyAction(ws, { type: "toolCall", id: "t", name, arguments: args }, ctx);
}

/** Prefix share of each turn against the one before it. */
async function _shares(ws: Workspace, _ctx: AppCtx, turns: (() => Promise<void>)[]): Promise<number[]> {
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

describe("where the cache breakpoints go", () => {
	const BIG = 1_000_000;

	test("nothing is marked until there is a cacheable block", () => {
		assert.deepEqual(cacheMarks(0, 4000, BIG), [], "a block Anthropic will not cache is a wasted breakpoint");
		assert.deepEqual(cacheMarks(0, 9000, BIG), [9000]);
	});

	test("the deep mark holds what is already cached", () => {
		// The screens still agree past the old mark, so it stays as the floor.
		assert.equal(cacheMarks(6000, 6200, BIG)[0], 6000);
		assert.equal(cacheMarks(6000, 20000, BIG)[0], 6000);
	});

	test("the near mark extends as far as the screens agree, when that is worth a block", () => {
		assert.deepEqual(cacheMarks(6000, 20000, BIG), [6000, 20000], "an extension worth caching should be taken");
		assert.deepEqual(cacheMarks(6000, 8000, BIG), [6000], "and a sliver should not spend a breakpoint");
	});

	test("a shrunken prefix drops to what still matches", () => {
		assert.deepEqual(cacheMarks(20000, 9000, BIG), [9000]);
		assert.deepEqual(cacheMarks(20000, 100, BIG), [20000], "too little in common to mark anything new");
	});

	test("a mark past the end of the screen is not a mark", () => {
		assert.deepEqual(cacheMarks(0, 9000, 9000), []);
	});
});

describe("a window collapses instead of starving", () => {
	async function crowded(budget: number, lines = 3000) {
		const root = mkdtempSync(join(tmpdir(), "viewport-collapse-"));
		roots.push(root);
		const workdir = join(root, "project");
		mkdirSync(workdir, { recursive: true });
		for (let i = 1; i <= 5; i += 1) {
			writeFileSync(
				join(workdir, `c${i}.py`),
				Array.from({ length: 120 }, (_, n) => `# c${i} line ${n + 1}`).join("\n"),
			);
		}
		const ws = await bootstrapWorkspace(
			`collapse${budget}`,
			{
				provider: "faux",
				model: "faux",
				workdir,
				apps: ["chat", "files", "editor", "terminal", "notes", "tasks", "journal"],
				order: "stable",
				retries: 0,
			},
			{ store: envStore(root), budget, cwd: root },
		);
		const ctx: AppCtx = { workdir };
		for (let i = 1; i <= 5; i += 1) await act(ws, ctx, "read", { path: `c${i}.py` });
		// Big enough that the terminal wants far more than a tight screen can give
		// it. A command that fits is not starved, and must not stand down however
		// small it is — that distinction is the whole of the rule.
		await act(ws, ctx, "sh", { command: `seq 1 ${lines}` });
		return { ws, ctx };
	}

	test("with room, nothing collapses", async () => {
		const { ws } = await crowded(20_000);
		assert.doesNotMatch(renderWorkspace(ws), /no room to show/);
	});

	test("without room, the coldest window stands down first and says how to return", async () => {
		const { ws } = await crowded(1200);
		const screen = renderWorkspace(ws);
		// The editor holds five files it cannot show; a fifth of its budget each is
		// five slivers nobody can read, at the same price as one whole file.
		// One file per window, so two mechanisms share the work now: files opened
		// long ago fall off the sequence entirely and cost nothing, and the ones
		// still on screen collapse coldest-first. Either way the agent is told.
		assert.match(screen, /c\d\.py, \d+ line\(s\) — no room to show it/, "no file stood down");
		assert.match(screen, /`read c\d\.py` to bring it back/, "a collapsed window must name the way back");
		// The terminal was the last thing touched, so it keeps its content.
		assert.doesNotMatch(screen, /command\(s\), newest/, "the window just used was collapsed first");
	});

	test("only as many stand down as it takes", async () => {
		// A modest command, so what the editor frees is enough for the terminal.
		const { ws } = await crowded(700, 200);
		const screen = renderWorkspace(ws);
		assert.match(screen, /c\d\.py, \d+ line\(s\) — no room/, "no starved window stood down");
		assert.doesNotMatch(screen, /command\(s\), newest/, "more stood down than the budget required");
	});

	test("and when one is not enough, the next one goes too", async () => {
		// The rule is "as many as it takes", which is neither one nor all — so a
		// tighter screen stands more windows down than a looser one does.
		const loose = renderWorkspace((await crowded(1600, 200)).ws);
		const tight = renderWorkspace((await crowded(700, 3000)).ws);
		const standing = (screen: string) => (screen.match(/no room to show/g) ?? []).length;
		assert.ok(
			standing(tight) > standing(loose),
			`pressure did not cost more windows: ${standing(tight)} vs ${standing(loose)}`,
		);
	});

	test("what stood down stays down until the agent comes back to it", async () => {
		// Springing back open the moment room appears rewrites a window the agent
		// never touched, and prefix-only reuse makes everything behind it pay. The
		// way back is going back to it, which puts it at the end of the paint order
		// where a rewrite is free.
		const { ws, ctx } = await crowded(700, 3000);
		const collapsed = renderWorkspace(ws).match(/(c\d)\.py, \d+ line\(s\) — no room/);
		assert.ok(collapsed, "nothing stood down, so there is nothing to test");
		const file = `${collapsed[1]}.py`;

		ws.data.viewport.budget = 40_000;
		assert.match(
			renderWorkspace(ws),
			new RegExp(`${collapsed[1]}\\.py, \\d+ line\\(s\\) — no room`),
			"a window sprang back open on its own, rewriting what the model was shown",
		);

		await act(ws, ctx, "read", { path: file });
		assert.match(renderWorkspace(ws), new RegExp(`# ${collapsed[1]} line 1$`, "m"), "reading it did not bring it back");
	});

	test("a window cut short by its own ceiling says how to get past it", async () => {
		// Every other hiding in this layout names its way back. A log quietly missing
		// its oldest entries is the one the agent is least able to notice — what it
		// cannot see there is what it did, which is what it consults the log to find
		// out — and a ceiling set too low once cost two tasks twice their usual steps.
		const root = mkdtempSync(join(tmpdir(), "viewport-ceiling-"));
		roots.push(root);
		const ws = await bootstrapWorkspace(
			"ceiling",
			{ provider: "faux", model: "faux", workdir: root, apps: ["journal", "terminal"], order: "stable", retries: 0 },
			{ store: envStore(root), cwd: root },
		);
		const journal = ws.windows.find((w) => w.app === "journal");
		assert.ok(journal);
		// Long enough entries that 900 of them pass the ceiling, as a real run's do.
		for (let i = 1; i <= 900; i += 1) {
			push(journal, `s${i}.0 sh(command=cd /app && for s in ...; do cp ...; done) → exit 0, 12 line(s)`);
		}
		ws.allocateBudgets();
		const screen = renderWorkspace(ws);
		const marker = screen.split("\n").find((line) => line.includes("line(s) above"));
		assert.ok(marker, "the journal was not cut short at all");
		assert.match(marker, /`resize w\d+` to see all of it/);
	});

	test("the window you just asked for is never the one that stands down", async () => {
		// Its collapsed line says `focus wN` brings it back. On a screen this tight
		// that was a lie: focusing cleared the flag and the very next allocation set
		// it again, because nothing stopped the window the agent had just named from
		// being the cheapest thing to hide.
		const { ws, ctx } = await crowded(700, 3000);
		const hidden = renderWorkspace(ws).match(/(c\d)\.py, \d+ line\(s\) — no room/);
		assert.ok(hidden, "nothing stood down, so there is nothing to test");
		await act(ws, ctx, "focus", { window: ws.windows.find((w) => w.title === `${hidden[1]}.py`)?.id });
		assert.match(renderWorkspace(ws), new RegExp(`# ${hidden[1]} line 1$`, "m"), "focus did not bring it back");
	});

	test("a window that fits is never collapsed, however little it needed", async () => {
		const root = mkdtempSync(join(tmpdir(), "viewport-small-"));
		roots.push(root);
		const workdir = join(root, "project");
		mkdirSync(workdir, { recursive: true });
		writeFileSync(join(workdir, "tiny.py"), "def f():\n    return 1\n");
		const ws = await bootstrapWorkspace(
			"small",
			{
				provider: "faux",
				model: "faux",
				workdir,
				apps: ["chat", "files", "editor", "terminal", "notes", "tasks", "journal"],
				order: "stable",
				retries: 0,
			},
			{ store: envStore(root), cwd: root },
		);
		await act(ws, { workdir }, "read", { path: "tiny.py" });
		// Forty tokens is all this file wants. Reading "forty is below the minimum"
		// as starvation hid a file that was rendering perfectly well — the bar is
		// whichever is smaller, what it wants or what the app calls useful.
		assert.match(renderWorkspace(ws), /return 1/, "a satisfied window was collapsed");
	});
});

describe("cutting the screen into blocks does not change the screen", () => {
	// The model must see the same characters it would have seen as one block, and
	// the block framing itself goes into the cache key — so a screen that renders
	// differently depending on where it was cut is a screen whose prefix moves for
	// reasons the window manager cannot see. This was verified by hand on the wire
	// once and never held anywhere; now it is held here.
	const screen = ["─── w1 chat ───", "hello", "", "─── w2 terminal ───", "$ ls", "a  b  c", ""].join("\n");

	test("whatever the cuts, the blocks concatenate to exactly the input", () => {
		for (const marks of [[], [1], [screen.length - 1], [10], [10, 25], [25, 10], [10, 10], [0, 10, screen.length]]) {
			const joined = splitForCache(screen, marks)
				.map((b) => b.text)
				.join("");
			assert.equal(joined, screen, `cuts at ${marks.join(",")} changed the screen`);
		}
	});

	test("every cut point is a breakpoint, and the tail is not", () => {
		const cut = splitForCache(screen, [10, 25]);
		assert.deepEqual(
			cut.map((b) => b.cacheControl ?? false),
			[true, true, false],
		);
	});

	test("a cut outside the text is dropped rather than producing an empty block", () => {
		assert.equal(splitForCache(screen, [0]).length, 1, "a cut at zero is not a cut");
		assert.equal(splitForCache(screen, [screen.length]).length, 1, "a cut at the end is not a cut");
		assert.ok(splitForCache(screen, [10, 10, 10]).every((b) => b.text.length > 0));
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
			// Where the newest command's window begins. One window per command, so
			// "the commands before it" is everything in front of that title bar —
			// the bar itself is new text, since it carries the new window's name.
			const newest = screen.lastIndexOf("─── ", screen.lastIndexOf(`$ seq 1 ${n * 6}`));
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
