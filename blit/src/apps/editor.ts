/** editor — the files the agent has touched, all of them, rendered.
 *
 * This app contributes no tools. The agent does not open tabs or switch between
 * them; it calls `read`, `write` or `edit` with a path, and the OS puts the
 * result here. What the window shows afterwards is the OS's decision, and having
 * somewhere to make that decision is the whole point of a state layer.
 *
 * An earlier version made the agent navigate: `files_select`, `files_open`,
 * `editor_tab`, and only then an edit. It measured badly — twice the steps of a
 * plain message-list agent — for a reason obvious in hindsight. Cost control
 * belongs in the *render*, not in the *interaction*.
 *
 * A later version kept every file it read but privileged the last one: that tab
 * got the whole budget, the rest a 90-token sliver each. That is its own mistake.
 * If the agent read two files, both are useful to it — there is no reason to show
 * only the last. So the editor is a set of panes that *share* the window budget:
 * every open file is shown, in full when the budget allows, and only clipped —
 * fairly, each pane to its share — when it does not. The agent prunes what it no
 * longer needs with `close`; the OS never silently drops a file to a sliver.
 *
 *     ─── w4 editor · #3 · 3 files · ~2380/2600 tok ───
 *     [data.py]* ln 12-40/40
 *      12│    return quantity * unit_price
 *      …
 *     [main.py] ln 1-38/38
 *       1│import data
 *      …
 *     [SPEC.md] ln 1-30/45 (+15)
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, relative } from "node:path";
import { lineCost, takeWithin } from "../render.ts";
import { MAX_WINDOW_BUDGET, type WindowState } from "../workspace.ts";
import { type AppDef } from "./index.ts";

/** Lines of context shown above the region an operation touched. */
const AROUND = 6;

/**
 * A pane's flex-basis is its whole file. The only ceiling is the window itself:
 * a single open file may fill the entire editor window (so a 20K-token file, read
 * alone, shows in full), and no pane needs to ask for more than one window could
 * ever hold. The read cap a conventional agent bakes in ("at most 1000 lines") is
 * unnecessary here — the two-level budget already bounds what reaches the model.
 */
const MAX_PANE_TOKENS = MAX_WINDOW_BUDGET;

/** A pane never shrinks below this, so an open file always shows *something*. */
const MIN_PANE_TOKENS = 24;

/** Rough allowance the window keeps for its own title bar. */
const TITLE_ALLOWANCE = 20;

interface Tab {
	path: string;
	lines: string[];
	scroll: number;
	/** flex-shrink weight, 1 by default. A future per-pane resize sets this. */
	weight?: number;
}

function tabs(win: WindowState): Tab[] {
	const value = win.state.tabs;
	if (!Array.isArray(value)) {
		win.state.tabs = [];
		return win.state.tabs as Tab[];
	}
	return value as Tab[];
}

function currentIndex(win: WindowState): number {
	const list = tabs(win);
	if (!list.length) return -1;
	const raw = typeof win.state.current === "number" ? win.state.current : 0;
	return Math.max(0, Math.min(list.length - 1, raw));
}

/** Shorten an absolute path against the workspace's working directory. */
export function relativeTo(workdir: string, path: string): string {
	const rel = relative(workdir, path);
	return rel && !rel.startsWith("..") ? rel : path;
}

/**
 * One pane's rendered lines within a token budget: a header naming the file and
 * the visible range, then its numbered content from the pane's scroll position.
 * The token budget is the only limiter — a lone file in a large window renders in
 * full; a squeezed one shows what its share allows, with the rest marked `(+N)`.
 */
function renderPane(tab: Tab, current: boolean, budget: number, scroll: number): string[] {
	const total = tab.lines.length;
	const width = String(Math.max(1, total)).length;
	const from = Math.max(0, Math.min(scroll, Math.max(0, total - 1)));
	// A line costs at least one token, so no more than `budget` of them can ever
	// fit — number only that many rather than the whole tail of a huge file.
	const numbered = tab.lines
		.slice(from, from + Math.max(1, budget))
		.map((line, i) => `${String(from + i + 1).padStart(width)}│${line.replace(/\t/g, "    ")}`);
	// The header always shows; the content takes whatever budget is left.
	const shown = takeWithin(numbered, Math.max(0, budget - 2));
	const rest = total - from - shown.length;
	const header =
		`[${basename(tab.path)}]${current ? "*" : ""} ` +
		(total === 0 ? "empty" : `ln ${from + 1}-${from + shown.length}/${total}${rest > 0 ? ` (+${rest})` : ""}`);
	return [header, ...shown];
}

/**
 * A pane's flex-basis: the tokens it would spend to show its whole file, capped
 * at what a single window could ever hold. Summed across panes, this is the
 * editor window's demand in the workspace-level water-fill — so the window grows
 * to hold everything open, up to its own maximum.
 */
function paneDemand(tab: Tab): number {
	const width = String(Math.max(1, tab.lines.length)).length;
	let cost = 4; // header
	for (let i = 0; i < tab.lines.length; i += 1) {
		cost += lineCost(`${String(i + 1).padStart(width)}│${(tab.lines[i] ?? "").replace(/\t/g, "    ")}`);
		if (cost >= MAX_PANE_TOKENS) return MAX_PANE_TOKENS;
	}
	return cost;
}

/**
 * How much budget each pane gets, in order.
 *
 * The starting strategy is equal shares (weighted, so a future per-pane resize
 * is a matter of setting `weight`): when the budget covers every pane's full
 * demand, each gets it and all files show whole; when it does not, the shortfall
 * is split in proportion to weight and clamped to what each pane can use, so no
 * pane hoards budget another could spend. The single place to change how panes
 * divide the window.
 */
function paneBudgets(list: Tab[], usable: number): number[] {
	const want = list.map((tab) => Math.max(MIN_PANE_TOKENS, paneDemand(tab)));
	if (want.reduce((a, b) => a + b, 0) <= usable) return want;

	const weights = list.map((tab) => Math.max(1, tab.weight ?? 1));
	const out = new Array(list.length).fill(0);
	const settled = new Array(list.length).fill(false);
	let pool = usable;
	// Water-fill: hand out by weight, freeze any pane that hits its demand, and
	// re-share the overflow until the pool is spent or everyone is satisfied.
	for (let guard = 0; guard < list.length + 2; guard += 1) {
		const active = list.map((_, i) => i).filter((i) => !settled[i]);
		if (!active.length || pool <= 0) break;
		// `active` indexes `list`, so every lookup below is in range; the defaults
		// are only here to satisfy the checker's index rule.
		const totalW = active.reduce((sum, i) => sum + (weights[i] ?? 1), 0);
		let overflowed = false;
		for (const i of active) {
			const demand = want[i] ?? 0;
			const share = (pool * (weights[i] ?? 1)) / totalW;
			if (share >= demand) {
				out[i] = demand;
				settled[i] = true;
				pool -= demand;
				overflowed = true;
			}
		}
		if (!overflowed) {
			for (const i of active) out[i] = Math.floor((pool * (weights[i] ?? 1)) / totalW);
			break;
		}
	}
	return out.map((n, i) => Math.max(MIN_PANE_TOKENS, n));
}

/** Rebuild the flat buffer: every pane at its cap, for demand and scrollback. */
function refresh(win: WindowState): void {
	const list = tabs(win);
	if (!list.length) {
		win.lines = ["(no file open)"];
		win.title = "(empty)";
		win.scroll = 0;
		return;
	}
	const index = currentIndex(win);
	const flat: string[] = [];
	for (let i = 0; i < list.length; i += 1) {
		const tab = list[i] as Tab;
		flat.push(...renderPane(tab, i === index, MAX_PANE_TOKENS, tab.scroll));
	}
	win.lines = flat;
	win.title = basename((list[index] as Tab).path);
	// The window's scroll tracks the current pane, so a generic `scroll_window`
	// moves the file in focus while the others hold their own positions.
	win.scroll = (list[index] as Tab).scroll;
}

/**
 * Show a file, at a line if one matters.
 *
 * Reading the same file twice reuses its pane instead of producing a second
 * copy. The state layer knows they are the same file; a transcript only knows it
 * received two blobs of text.
 */
export function showFile(win: WindowState, path: string, line?: number): string {
	if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`not a readable file: ${path}`);
	const list = tabs(win);
	const body = readFileSync(path, "utf8").split("\n");
	const at = line === undefined ? undefined : Math.max(0, Math.min(body.length - 1, line - 1 - AROUND));
	const existing = list.findIndex((tab) => tab.path === path);

	if (existing >= 0) {
		const tab = list[existing] as Tab;
		tab.lines = body;
		if (at !== undefined) tab.scroll = at;
		win.state.current = existing;
	} else {
		list.push({ path, lines: body, scroll: at ?? 0 });
		win.state.current = list.length - 1;
	}
	refresh(win);
	return `${basename(path)}, ${body.length} lines`;
}

/** Write a file and show it. Creating and overwriting are the same operation. */
export function writeFile(win: WindowState, path: string, content: string): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	showFile(win, path);
	return `wrote ${basename(path)}, ${content.split("\n").length} lines`;
}

/**
 * Replace an exact snippet, then show the region it changed.
 *
 * Showing the changed region rather than the whole file is the state layer
 * earning its keep: the OS knows where the edit landed, so the agent does not
 * spend a step navigating there to confirm it.
 */
export function applyEdit(win: WindowState, path: string, old: string, replacement: string, all: boolean): string {
	if (!existsSync(path)) throw new Error(`not a file: ${path}`);
	const body = readFileSync(path, "utf8");
	const count = old ? body.split(old).length - 1 : 0;
	if (count === 0) throw new Error(`that text is not in ${basename(path)}`);
	if (count > 1 && !all) throw new Error(`that text occurs ${count} times in ${basename(path)}; add context or set all`);

	const next = all ? body.split(old).join(replacement) : body.replace(old, replacement);
	writeFileSync(path, next);
	const line = body.slice(0, body.indexOf(old)).split("\n").length;
	showFile(win, path, line);
	return `edited ${basename(path)} at line ${line}${all && count > 1 ? ` and ${count - 1} more` : ""}`;
}

export const editor: AppDef = {
	name: "editor",
	summary: "every file you have read or changed, shown together; the OS puts them here, you never open them yourself",
	defaults: { budget: 2600, anchor: "top" },

	open(_arg, win) {
		win.state.tabs = [];
		win.state.current = 0;
		refresh(win);
	},

	/**
	 * Every open file, each with a share of the budget.
	 *
	 * A human editor renders only the tab you are looking at, because a person has
	 * one pair of eyes. An agent does not: asked to check an implementation against
	 * a spec, it needs both on screen at once, and an earlier build that showed one
	 * spent eighteen steps flipping between them. So all panes render, sharing the
	 * budget — full when it fits, fairly clipped when it does not.
	 */
	body(win) {
		const list = tabs(win);
		if (!list.length) return ["(no file open)"];
		const usable = Math.max(MIN_PANE_TOKENS * list.length, win.budget - TITLE_ALLOWANCE);
		const budgets = paneBudgets(list, usable);
		const index = currentIndex(win);
		const out: string[] = [];
		for (let i = 0; i < list.length; i += 1) {
			const tab = list[i] as Tab;
			// The focused pane follows the window's own scroll (so `scroll_window`
			// moves it); the rest stay where they were last shown.
			const scroll = i === index ? win.scroll : tab.scroll;
			if (i > 0) out.push("");
			out.push(...renderPane(tab, i === index, budgets[i] as number, scroll));
		}
		return out;
	},

	status(win) {
		const n = tabs(win).length;
		return n ? `${n} file${n > 1 ? "s" : ""}` : "no files";
	},
};
