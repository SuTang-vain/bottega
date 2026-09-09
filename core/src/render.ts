/** Rendering the workspace into the prompt.
 *
 * This module *is* the experiment. Everything the model sees each turn comes out
 * of `renderWorkspace` — one snapshot of the visible windows — so the context is
 * bounded by what the windows are allowed to spend, not by how long the agent
 * has been working.
 *
 * The unit is the **token**, everywhere. A context is a one-dimensional
 * sequence: there is no screen, so there are no rows to count and no width to
 * clip against. A window declares a token budget; its content is filled in from
 * its anchor until that budget is spent, and the rest stays in the buffer. The
 * same rule applies to structure *inside* a window — an editor's peek at a
 * background tab is a token allowance, not a line count.
 */

import { createHash } from "node:crypto";
import { type Ctx, ctxOf, enabledApps, getApp, usageOf } from "./app.ts";
import type { Order, WindowState, Workspace } from "./workspace.ts";

/**
 * Cheap, provider-agnostic token estimate.
 *
 * Everything here is budgeted with this, not with a real tokenizer, so the
 * numbers are consistent with each other but only approximately right against
 * any given model's billing.
 */
export function estimateTokens(text: string): number {
	return Math.max(1, Math.ceil(text.length / 4));
}

/** What one line costs once its newline is counted. */
export function lineCost(line: string): number {
	return Math.max(1, Math.ceil((line.length + 1) / 4));
}

/** Fill lines from an array until `budget` tokens are spent. */
export function takeWithin(lines: string[], budget: number): string[] {
	const out: string[] = [];
	let left = budget;
	for (const line of lines) {
		const cost = lineCost(line);
		if (out.length && cost > left) break;
		out.push(line);
		left -= cost;
	}
	return out;
}

/** The slice of a window's buffer that is currently on screen. */
export interface Slice {
	lines: string[];
	/** 1-based inclusive line numbers, for the title bar. */
	from: number;
	to: number;
	total: number;
	above: number;
	below: number;
	/** What the slice costs, in tokens. */
	cost: number;
}

/** Fixed lines an app draws under the title bar; they spend the budget too. */
function chromeOf(win: WindowState, ctx: Ctx): string[] {
	return getApp(win.app).chrome?.(win, ctx) ?? [];
}

export function slice(win: WindowState, ctx: Ctx): Slice {
	const total = win.lines.length;
	const chrome = chromeOf(win, ctx);
	const overhead = chrome.reduce((sum, line) => sum + lineCost(line), 0) + TITLE_BAR_ALLOWANCE;
	const budget = Math.max(MIN_CONTENT_TOKENS, win.budget - overhead);

	let lines: string[];
	let start: number;
	if (win.anchor === "bottom") {
		// Fill backwards from the tail, then flip: the newest content is what a
		// log-shaped window is for.
		const end = Math.max(0, total - win.scroll);
		const taken = takeWithin(win.lines.slice(0, end).reverse(), budget).reverse();
		start = end - taken.length;
		lines = taken;
	} else {
		start = Math.max(0, Math.min(win.scroll, Math.max(0, total - 1)));
		lines = takeWithin(win.lines.slice(start), budget);
	}
	const end = start + lines.length;
	return {
		lines,
		from: total === 0 ? 0 : start + 1,
		to: end,
		total,
		above: start,
		below: Math.max(0, total - end),
		cost: lines.reduce((sum, line) => sum + lineCost(line), 0),
	};
}

/** Rough allowance for the title bar, so a window's budget covers its own chrome. */
const TITLE_BAR_ALLOWANCE = 20;

/** However tight the budget, a window shows something. */
const MIN_CONTENT_TOKENS = 12;

/**
 * The title bar. `range` is the single-buffer "ln from-to/total" — omitted for an
 * app that owns its body (the editor holds several files, so one line range is a
 * fiction); `cost` is what the body actually spent, whichever path produced it.
 */
function titleBar(ctx: Ctx, win: WindowState, range?: Slice): string {
	const app = getApp(win.app);
	// `w7` is the whole of a window's identity: assigned when it opens, never
	// reused, never renumbered. The bar used to also carry `#N`, the window's
	// current place in the sequence — which is a fact about *everything else*, so
	// closing one window rewrote the title of every window after it, and a title
	// sits in front of its own content. An immutable name costs nothing to keep
	// still; a position cannot be kept still by anyone.
	const bits = [`${win.id} ${win.app}`];
	if (win.title) bits.push(win.title);
	const status = app.status(win, ctx);
	// Apps whose status *is* their title shouldn't say it twice.
	if (status && status !== win.title) bits.push(status);
	if (range) bits.push(range.total ? `ln ${range.from}-${range.to}/${range.total}` : "empty");
	// No token readout, and no focus marker.
	//
	// Both existed to inform controls the agent has never once reached for: across
	// 69 benchmark runs and 2019 tool calls, `resize`, `scroll_window` and
	// `focus` were called zero times each. What they did do was
	// change. A window's budget is reallocated every render, so any window whose
	// demand moved rewrote every other window's title bar — and a title sits *in
	// front of* its own content, so a bar that twitches throws away the whole
	// window behind it. In the terminal, which is 55% of a typical screen and
	// appends on nearly every step, that one line was costing the entire
	// scrollback below it.
	// Locked says one thing and it is about `close`: this window will refuse. It
	// used to read "docked", which also promised a position — and the position is
	// no longer part of the promise.
	if (win.locked) bits.push("locked");
	return `─── ${bits.join(" · ")} ───`;
}

/** One window as a block of text: title bar, the app's chrome, then content. */
/**
 * What a window says for itself when it stands down to one line. It has to
 * name what is behind it and the way back, because from the agent's side a
 * collapsed window and a lost one look the same.
 */
export function collapsedLine(win: WindowState, ctx: Ctx): string {
	const app = getApp(win.app);
	if (app.collapsed) return app.collapsed(win, ctx);
	const what = win.title || app.name;
	return `${what} · ${win.lines.length} line(s) — no room to show it; \`focus ${win.id}\` to bring it back`;
}

function renderWindow(ws: Workspace, win: WindowState): string[] {
	const app = getApp(win.app);
	const ctx = ctxOf(ws);
	// Collapsed: the screen could not afford this window's full form.
	if (win.collapsed) return [titleBar(ctx, win), collapsedLine(win, ctx)];
	// An app may own its whole body given the now-known budget — the editor lays
	// out several files this way, each with a share, rather than one file and a
	// sliver of the rest.
	if (app.body) return [titleBar(ctx, win), ...app.body(win, ctx)];
	const view = slice(win, ctx);
	const out = [titleBar(ctx, win, view), ...chromeOf(win, ctx)];
	// A window that is short of its own content because it hit its *ceiling* —
	// rather than because the screen is crowded — has to say how to get past the
	// ceiling. Every other hiding in this layout names its way back (a collapsed
	// window names `focus`), and a log quietly missing its oldest entries is the
	// one the agent is least able to notice: what it cannot see there is what it
	// did, which is exactly what it consults the log to find out.
	const ceiling = app.defaults.maxContent ?? 0;
	const capped = ceiling > 0 && win.budget >= ceiling && view.above > 0;
	if (view.above) out.push(`⋮ ${view.above} line(s) above${capped ? ` — \`resize ${win.id}\` to see all of it` : ""}`);
	out.push(...view.lines);
	if (view.below) out.push(`⋮ ${view.below} line(s) below`);
	return out;
}

/**
 * The installed apps and their verbs, as a block at the top of the screen.
 *
 * On the screen rather than in the system prompt because it changes when an
 * app is installed, and the prompt must not: the catalog is a window's worth
 * of text in front of the windows, and installing an app repaints it alone.
 */
export function appsBlock(ws: Workspace): string[] {
	const installed = enabledApps(ws.data.config.apps).filter((app) => app.installable);
	if (!installed.length) return [];
	const lines = [`─── apps · ${installed.length} installed · \`app(name, "verb …")\` drives them ───`];
	for (const app of installed) {
		lines.push(`${app.name} — ${app.summary}`);
		for (const verb of app.verbs) lines.push(`  ${usageOf(verb)} — ${verb.description.split(/(?<=\.)\s/)[0]}`);
	}
	return lines;
}

/** Windows in this turn's prompt: all of them. */
export function composited(ws: Workspace): WindowState[] {
	return ws.onScreen();
}

/**
 * Paint order.
 *
 * A compositor may paint in any order it likes; what it must not do is disturb
 * what is already correct. The same applies to a prompt: cached tokens are only
 * reusable while they stay a byte-identical *prefix*. So the least recently
 * damaged windows go first and freshly changed ones go last, where a change
 * costs one cache miss instead of invalidating everything behind it.
 *
 * Every window sorts by this rule, including the ones the agent cannot close.
 * Notes and a plan are typically the *stillest* things on a screen, so a rule
 * that exempted them was spending their earned place in the prefix on a
 * guarantee they never needed.
 */
export function paintOrder(ws: Workspace, windows: WindowState[], order: Order): WindowState[] {
	if (order === "spatial") return windows;
	const position = new Map(ws.windows.map((win, index) => [win.id, index]));
	// A window that changes by its nature — a terminal, growing on every command —
	// sorts behind the ones that change by circumstance, whatever the damage
	// record says this turn. Damage can only notice such a window moved *after*
	// it moved, and by then it has already displaced everything behind it. This
	// is the console docked at the bottom of an IDE: not a judgement about how
	// noisy it has been lately, a decision about where noise belongs.
	const rank = (win: WindowState): number => (paintsLast(ws, win) ? 1 : 0);
	return [...windows].sort(
		(a, b) => rank(a) - rank(b) || a.changedAt - b.changedAt || (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0),
	);
}

/**
 * Whether this window belongs at the end, behind everything that holds still.
 *
 * The flag is the app's, except where it cannot be: the conversation's change
 * rate is a fact about how the session is being run — handed one task, or talked
 * to — and the session is the only thing that knows which.
 */
function paintsLast(ws: Workspace, win: WindowState): boolean {
	const flag = getApp(win.app).defaults.volatile;
	return flag === "interactive" ? ws.data.interactive === true : flag === true;
}

/** The complete prompt body: everything the model sees this turn. */
export function renderWorkspace(ws: Workspace): string {
	// Budgets are shared out fresh each render, so the title bars and the slices
	// below all reflect the same, current allocation.
	ws.allocateBudgets();
	const config = ws.data.config;
	const visible = paintOrder(ws, composited(ws), config.order ?? "stable");

	// Everything above the windows must be invariant across steps, or the whole
	// body misses the cache on line one.
	const parts: string[] = [`WORKSPACE · workdir ${config.workdir}`];
	const apps = appsBlock(ws);
	if (apps.length) parts.push(apps.join("\n"));
	if (visible.length) parts.push(visible.map((win) => renderWindow(ws, win).join("\n")).join("\n\n"));
	else parts.push("(no windows — `open` one)");

	// The volatile globals live after the stable window prefix.
	const spent = visible.reduce((sum, win) => sum + win.budget, 0);
	const status = [
		`─── screen · step ${ws.data.step} · ${ws.windows.length} window(s) · ` +
			`~${spent}/${ws.data.viewport.budget} tok budgeted ───`,
	];
	if (config.order !== "spatial") {
		status.push("(windows above are ordered least-recently-changed first, not by when they opened)");
	}
	// A navigation loop is invisible from the inside: every screen looks like a
	// reasonable place to look next. Saying how long it has been since anything
	// actually changed is the cheapest way to make it visible.
	const idle = idleSteps(ws);
	if (idle >= 3) {
		status.push(
			`! nothing has changed in ${idle} steps — you have been looking, not acting. ` +
				`Make the next concrete change, or say what is blocking you.`,
		);
	}
	// A busier loop that idle misses: the same call made again and again with the
	// same result. Each action "changes" something, so idle stays at zero, but the
	// agent is circling. This is the failure that runs a task to the step cap.
	const loop = stall(ws);
	if (loop.repeats >= STALL_WARN) {
		status.push(
			`! \`${loop.label}\` has run ${loop.repeats} times with the same result — repeating it will not ` +
				`change the outcome. Try a different approach, or if the task cannot be finished, say so.`,
		);
	}
	// The status line goes at the very end, because it carries the step number and
	// so changes on every single turn by construction. It used to sit between the
	// windows and the memory ones, which meant notes, tasks and the journal sat
	// behind a line that could never match — they were structurally excluded from
	// the reusable prefix no matter how still they held.
	parts.push(status.join("\n"));
	return `${parts.join("\n\n").trimEnd()}\n`;
}

/** Steps since anything with consequences happened. */
function idleSteps(ws: Workspace): number {
	const last = ws.data.lastChangeStep;
	if (last === null) return ws.data.step;
	return ws.data.step - last;
}

/** How many recent actions to look back over for a stall. */
const STALL_WINDOW = 20;
/** Identical repeats that earn a warning in the render… */
const STALL_WARN = 3;
/** …and the count at which the loop gives up rather than run to the step cap. */
export const STALL_STOP = 6;

/**
 * The most-repeated recent action and how many times it recurred *identically*.
 *
 * Identity is tool, arguments, and result together: re-running a test after a
 * fix produces a different note (fail → pass) and does not count, but running
 * the same command and getting the same output again does. That is the precise
 * shape of a stall — motion without progress — and it is invisible to
 * `idleSteps`, which only asks whether *something* changed, not whether the same
 * nothing keeps happening.
 */
export function stall(ws: Workspace): { repeats: number; label: string } {
	const recent = ws.data.recent.slice(-STALL_WINDOW);
	const counts = new Map<string, { n: number; tool: string; args: string }>();
	let best = { n: 0, tool: "", args: "" };
	for (const entry of recent) {
		const key = JSON.stringify([entry.tool, entry.args, entry.note]);
		const seen = counts.get(key) ?? { n: 0, tool: entry.tool, args: entry.args };
		seen.n += 1;
		counts.set(key, seen);
		if (seen.n > best.n) best = seen;
	}
	const args = best.args.length > 48 ? `${best.args.slice(0, 47)}…` : best.args;
	return { repeats: best.n, label: `${best.tool}(${args})` };
}

/**
 * Record what each window rendered to, and stamp the ones that moved.
 *
 * Called right after the prompt for a step is built, so the next step's paint
 * order reflects exactly what changed during this one.
 */
export function trackDamage(ws: Workspace, step: number): string[] {
	ws.allocateBudgets();
	const damaged: string[] = [];
	for (const win of composited(ws)) {
		const hash = createHash("sha1").update(renderWindow(ws, win).join("\n")).digest("hex").slice(0, 12);
		if (hash === win.blockHash) continue;
		win.blockHash = hash;
		win.changedAt = step;
		damaged.push(win.id);
	}
	return damaged;
}

// -- instrumentation ----------------------------------------------------------

export interface CostRow {
	id: string;
	app: string;
	visible: boolean;
	budget: number;
	buffered: number;
	tokens: number;
	bufferTokens: number;
}

/**
 * What each window costs this turn, versus what its whole buffer would cost —
 * i.e. what a message list would have kept.
 */
export function costs(ws: Workspace): { rows: CostRow[]; rendered: number; ifUnbounded: number } {
	const shown = new Set(composited(ws).map((w) => w.id));
	const rows = ws.windows.map((win) => ({
		id: win.id,
		app: win.app,
		visible: shown.has(win.id),
		budget: win.budget,
		buffered: win.lines.length,
		tokens: shown.has(win.id) ? estimateTokens(renderWindow(ws, win).join("\n")) : 0,
		bufferTokens: estimateTokens(win.lines.join("\n")),
	}));
	return {
		rows,
		rendered: estimateTokens(renderWorkspace(ws)),
		ifUnbounded: rows.reduce((sum, row) => sum + row.bufferTokens, 0),
	};
}
