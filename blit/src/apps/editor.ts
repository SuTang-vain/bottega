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

/**
 * A region of a file the agent has looked at, as a half-open line range.
 *
 * Two reads at different offsets are two regions, not one that replaced the
 * other — the same thing a person does when they split a window to see a call
 * site and its definition at once. The agent has no memory outside this screen,
 * so a region it asked for is a region it still needs; the previous model kept
 * one scroll position per file and silently dropped the first look.
 */
interface Span {
	from: number;
	to: number;
}

/** Regions this close together are one region; the gap is not worth a marker. */
const SPAN_JOIN = 4;

interface Tab {
	path: string;
	/**
	 * Set when the budget could not afford this file and it was reduced to a
	 * label, and cleared only when the agent reads or edits it again. Never
	 * cleared by the budget growing: unfolding rewrites text the model has been
	 * shown, and every cached token behind it goes with it.
	 */
	folded?: boolean;
	lines: string[];
	spans: Span[];
	/** flex-shrink weight, 1 by default. A future per-pane resize sets this. */
	weight?: number;
}

/** One rendered region: which file, which part of it, and where it sits. */
interface View {
	tab: Tab;
	span: Span;
	tabIndex: number;
	spanIndex: number;
}

function tabs(win: WindowState): Tab[] {
	const value = win.state.tabs;
	if (!Array.isArray(value)) {
		win.state.tabs = [];
		return win.state.tabs as Tab[];
	}
	// Tolerate a workspace saved by the previous model, which had one scroll
	// position per file and no spans at all.
	for (const tab of value as (Tab & { scroll?: number })[]) {
		if (!Array.isArray(tab.spans)) {
			const from = Math.max(0, Math.min(tab.scroll ?? 0, Math.max(0, tab.lines.length - 1)));
			tab.spans = [{ from, to: tab.lines.length }];
		}
	}
	return value as Tab[];
}

/** Clamp to the file, drop the empty, merge what overlaps or nearly touches. */
function normalise(spans: Span[], total: number): Span[] {
	const clamped = spans
		.map((s) => ({ from: Math.max(0, Math.min(s.from, total)), to: Math.max(0, Math.min(s.to, total)) }))
		.filter((s) => s.to > s.from)
		.sort((a, b) => a.from - b.from);
	const out: Span[] = [];
	for (const span of clamped) {
		const last = out[out.length - 1];
		// Overlapping or near-adjacent regions become one, so a file read in two
		// passes does not render the same lines twice under the same numbers.
		if (last && span.from <= last.to + SPAN_JOIN) last.to = Math.max(last.to, span.to);
		else out.push({ ...span });
	}
	return out.length ? out : total > 0 ? [{ from: 0, to: total }] : [];
}

/** Every open region, in file order — the unit the budget is shared between. */
function views(list: Tab[]): View[] {
	const out: View[] = [];
	list.forEach((tab, tabIndex) =>
		tab.spans.forEach((span, spanIndex) => out.push({ tab, span, tabIndex, spanIndex })),
	);
	return out;
}

/** Index into `views(...)` of the region an action last touched. */
function currentView(win: WindowState, all: View[]): number {
	if (!all.length) return -1;
	const raw = typeof win.state.current === "number" ? win.state.current : 0;
	return Math.max(0, Math.min(all.length - 1, raw));
}

/** Shorten an absolute path against the workspace's working directory. */
export function relativeTo(workdir: string, path: string): string {
	const rel = relative(workdir, path);
	return rel && !rel.startsWith("..") ? rel : path;
}

/**
 * One region's rendered lines within a token budget: a header naming the file and
 * the range it covers, then its numbered content. The token budget is the only
 * limiter — a lone file in a large window renders in full; a squeezed one shows
 * what its share allows, with the rest of *this region* marked `(+N)`.
 */
function renderView(view: View, current: boolean, budget: number): string[] {
	const { tab, span } = view;
	const total = tab.lines.length;
	const width = String(Math.max(1, total)).length;
	const from = Math.max(0, Math.min(span.from, Math.max(0, total - 1)));
	const wanted = Math.max(0, span.to - from);
	// A line costs at least one token, so no more than `budget` of them can ever
	// fit — number only that many rather than the whole tail of a huge region.
	const numbered = tab.lines
		.slice(from, from + Math.min(wanted, Math.max(1, budget)))
		.map((line, i) => `${String(from + i + 1).padStart(width)}│${line.replace(/\t/g, "    ")}`);
	// The header always shows; the content takes whatever budget is left.
	const shown = takeWithin(numbered, Math.max(0, budget - 2));
	const rest = wanted - shown.length;
	const header =
		// No marker for the current pane: it moved between panes on every read, and
		// a pane that loses it is rewritten along with everything after it. What it
		// marked was the target of `scroll_window`, called zero times in 69 runs.
		`[${basename(tab.path)}] ` +
		(total === 0 ? "empty" : `ln ${from + 1}-${from + shown.length}/${total}${rest > 0 ? ` (+${rest})` : ""}`);
	return [header, ...shown];
}

/** What separates two regions of one file, so a gap is never mistaken for a cut. */
function gapMarker(previous: Span, next: Span): string {
	return `⋯ ${next.from - previous.to} line(s) not shown ⋯`;
}

/** The same region slid `by` lines along the file, keeping its length. */
function shifted(view: View, by: number): View {
	if (!by) return view;
	const total = view.tab.lines.length;
	const length = view.span.to - view.span.from;
	const from = Math.max(0, Math.min(view.span.from + by, Math.max(0, total - 1)));
	return { ...view, span: { from, to: Math.min(total, from + length) } };
}

/**
 * A pane's flex-basis: the tokens it would spend to show its whole file, capped
 * at what a single window could ever hold. Summed across panes, this is the
 * editor window's demand in the workspace-level water-fill — so the window grows
 * to hold everything open, up to its own maximum.
 */
function viewDemand(view: View): number {
	const { tab, span } = view;
	const width = String(Math.max(1, tab.lines.length)).length;
	let cost = 4; // header
	// Measured against the *file*, never against what was rendered last turn.
	// Deriving demand from the previous render is self-fulfilling: a region shown
	// in part asks for less, so it is shown in less, and a 165-line file stayed
	// clipped to 135 while the screen had 192,000 tokens spare.
	for (let i = span.from; i < span.to; i += 1) {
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
/**
 * Decide which files are labels this turn, newest first, and record it.
 *
 * Newest first because attention has locality — across 69 benchmark runs the
 * same window was the hot one on 94% of consecutive steps — so the file being
 * worked on is the one that must stay whole. Folding is one-way: a file that
 * fits again later stays a label until the agent asks for it, because the cost
 * of unfolding is not this pane, it is the whole screen after it.
 */
function settleFolding(list: View[], current: number, usable: number): void {
	let spent = 0;
	for (let i = list.length - 1; i >= 0; i -= 1) {
		const view = list[i] as View;
		if (i === current) {
			view.tab.folded = false;
			spent += Math.max(MIN_PANE_TOKENS, Math.min(viewDemand(view), usable));
			continue;
		}
		if (view.tab.folded) {
			spent += MIN_PANE_TOKENS;
			continue;
		}
		const want = Math.max(MIN_PANE_TOKENS, viewDemand(view));
		if (spent + want <= usable) spent += want;
		else {
			view.tab.folded = true;
			spent += MIN_PANE_TOKENS;
		}
	}
}

function paneBudgets(list: View[], usable: number): number[] {
	const want = list.map((view) => Math.max(MIN_PANE_TOKENS, viewDemand(view)));
	if (want.reduce((a, b) => a + b, 0) <= usable) return want;

	const weights = list.map((view) => Math.max(1, view.tab.weight ?? 1));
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

/** Rebuild the flat buffer: every region in full, for demand and scrollback. */
function refresh(win: WindowState): void {
	const list = tabs(win);
	const all = views(list);
	if (!all.length) {
		win.lines = ["(no file open)"];
		win.title = "(empty)";
		win.scroll = 0;
		return;
	}
	const index = currentView(win, all);
	const flat: string[] = [];
	all.forEach((view, i) => {
		const before = all[i - 1];
		if (before?.tab === view.tab) flat.push(gapMarker(before.span, view.span));
		else if (i > 0) flat.push("");
		flat.push(...renderView(view, i === index, MAX_PANE_TOKENS));
	});
	win.lines = flat;
	// The title stays on the *first* file this window ever opened, rather than
	// following whichever was read last. A title bar sits in front of every pane
	// below it, so a name that changes on every read rewrites the whole window;
	// each pane already names itself, and the off-screen listing only needs
	// something to call this window by.
	if (!win.title || win.title === "(empty)") win.title = basename((all[0] as View).tab.path);
	win.scroll = 0;
}

/**
 * Show a file, or a part of one.
 *
 * The same file read twice at different places keeps *both* regions, the way a
 * person splits a window to see a call site and its definition together. The
 * agent remembers nothing outside this screen, so dropping the first look is
 * dropping the reason it read the second. Regions that overlap or nearly touch
 * are merged, so re-reading around the same place does not duplicate lines.
 *
 * `offset`/`limit` are the conventional read arguments; without them the whole
 * file is the region.
 */
export function showFile(win: WindowState, path: string, offset?: number, limit?: number): string {
	if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`not a readable file: ${path}`);
	const list = tabs(win);
	const body = readFileSync(path, "utf8").split("\n");
	const total = body.length;

	const asked: Span =
		offset === undefined
			? { from: 0, to: total }
			: {
					from: Math.max(0, Math.min(offset - 1, Math.max(0, total - 1))),
					to: limit === undefined ? total : Math.max(0, Math.min(offset - 1 + limit, total)),
				};

	let tab = list.find((candidate) => candidate.path === path);
	if (!tab) {
		tab = { path, lines: body, spans: [] };
		list.push(tab);
	}
	tab.lines = body;
	tab.spans = normalise([...tab.spans, asked], total);
	// Asked for by name, so it is whole again whatever the budget decided earlier.
	// This is the one thing allowed to unfold a file: the agent's own action, not
	// arithmetic about who deserves room this turn.
	tab.folded = false;

	// Focus the region just asked for, wherever merging put it.
	const all = views(list);
	const landed = all.findIndex((v) => v.tab === tab && v.span.from <= asked.from && v.span.to >= Math.min(asked.to, total));
	win.state.current = landed >= 0 ? landed : Math.max(0, all.length - 1);

	refresh(win);
	const shown = tab.spans.reduce((sum, s) => sum + (s.to - s.from), 0);
	const where = tab.spans.length > 1 ? ` in ${tab.spans.length} regions` : "";
	return `${basename(path)}, ${shown} of ${total} lines${where}`;
}

/**
 * Stop showing a file. Its regions go; the file on disk is untouched.
 *
 * Without this the only way to reclaim editor space was to close the whole
 * window, taking every open file with it — so nothing was ever closed, ten files
 * accumulated sharing one budget, and the shell kept winning because `cat` costs
 * nothing after you have read it while `read` commits a pane for the rest of the
 * run. Note what the file taught you, then drop it.
 */
function closeFile(win: WindowState, path: string): string | undefined {
	const list = tabs(win);
	const at = list.findIndex((tab) => tab.path === path || basename(tab.path) === basename(path));
	if (at < 0) return undefined;
	const [gone] = list.splice(at, 1);
	win.state.current = 0;
	refresh(win);
	return list.length
		? `closed ${basename(gone?.path ?? path)}; ${list.length} file(s) still open`
		: `closed ${basename(gone?.path ?? path)}; the editor is empty`;
}

/**
 * Write a file and show it. Creating and overwriting are the same operation.
 *
 * Overwriting reports what moved, not just how long the result is. An agent that
 * rewrites a file — which is a reasonable thing to do, and the thing models do
 * most — otherwise has no way to know whether it changed three lines or
 * accidentally dropped thirty, short of reading the file back. Naming the delta
 * is the same courtesy an editor's gutter pays a person.
 */
export function writeFile(win: WindowState, path: string, content: string): string {
	const existed = existsSync(path);
	const before = existed ? readFileSync(path, "utf8").split("\n") : [];
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	showFile(win, path);
	const after = content.split("\n");
	if (!existed) return `created ${basename(path)}, ${after.length} lines`;
	const kept = new Set(before);
	const added = after.filter((line) => !kept.has(line)).length;
	const present = new Set(after);
	const removed = before.filter((line) => !present.has(line)).length;
	const delta = added || removed ? ` (+${added} −${removed})` : " (unchanged)";
	return `wrote ${basename(path)}, ${after.length} lines${delta}`;
}

/**
 * Replace an exact snippet, then show the region it changed.
 *
 * Showing the changed region rather than the whole file is the state layer
 * earning its keep: the OS knows where the edit landed, so the agent does not
 * spend a step navigating there to confirm it.
 */
/** The line the replacement landed on, and how the window should show it. */
function afterEdit(win: WindowState, path: string, line: number, replacement: string): void {
	const span = replacement.split("\n").length + AROUND * 2;
	showFile(win, path, Math.max(1, line - AROUND), span);
}

/**
 * Replace lines `offset`..`offset+limit-1` with `replacement`.
 *
 * The counterpart of `read offset/limit`, and for the same reason. An edit
 * matched by exact text asks the agent to reproduce, character for character,
 * something it is only *looking at* — while the line numbers beside it are
 * unambiguous and already on screen. Getting the snippet slightly wrong throws,
 * and a throw pushes the agent back to rewriting the whole file, which costs an
 * order of magnitude more output and risks the parts that were already right.
 * Across the suite that is exactly what happened: 122 whole-file writes against
 * 23 edits, one 27-line file rewritten 52 times.
 */
export function replaceLines(
	win: WindowState,
	path: string,
	offset: number,
	limit: number,
	replacement: string,
): string {
	if (!existsSync(path)) throw new Error(`not a file: ${path}`);
	const lines = readFileSync(path, "utf8").split("\n");
	const from = Math.max(0, offset - 1);
	if (from >= lines.length) {
		throw new Error(`${basename(path)} has ${lines.length} lines; there is no line ${offset}`);
	}
	const count = Math.max(0, Math.min(limit, lines.length - from));
	const next = [...lines.slice(0, from), ...replacement.split("\n"), ...lines.slice(from + count)];
	writeFileSync(path, next.join("\n"));
	afterEdit(win, path, offset, replacement);
	const added = replacement.split("\n").length;
	return `replaced ${count} line(s) at ${offset} with ${added} in ${basename(path)}`;
}

export function applyEdit(win: WindowState, path: string, old: string, replacement: string, all: boolean): string {
	if (!existsSync(path)) throw new Error(`not a file: ${path}`);
	const body = readFileSync(path, "utf8");
	const count = old ? body.split(old).length - 1 : 0;
	if (count === 0) {
		// A miss used to say only that the text was absent, and the cheapest way
		// out of that is to rewrite the file. Point at the closest thing actually
		// there, with its line number, so the next move is a corrected edit.
		throw new Error(`that text is not in ${basename(path)}${nearestHint(body, old)}`);
	}
	if (count > 1 && !all) throw new Error(`that text occurs ${count} times in ${basename(path)}; add context or set all`);

	const next = all ? body.split(old).join(replacement) : body.replace(old, replacement);
	writeFileSync(path, next);
	const line = body.slice(0, body.indexOf(old)).split("\n").length;
	afterEdit(win, path, line, replacement);
	return `edited ${basename(path)} at line ${line}${all && count > 1 ? ` and ${count - 1} more` : ""}`;
}

/** The line in `body` most like `wanted`, named so a failed edit can be fixed. */
function nearestHint(body: string, wanted: string): string {
	const target = wanted.trim().split("\n")[0]?.trim() ?? "";
	if (target.length < 3) return "";
	const lines = body.split("\n");
	let best = { score: 0, at: -1 };
	for (let i = 0; i < lines.length; i += 1) {
		const line = (lines[i] ?? "").trim();
		if (!line) continue;
		// Longest shared run of characters from the start, either direction —
		// cheap, and enough to find "the line you meant" for a whitespace or
		// one-token difference.
		let shared = 0;
		while (shared < line.length && shared < target.length && line[shared] === target[shared]) shared += 1;
		const score = shared / Math.max(line.length, target.length);
		if (score > best.score) best = { score, at: i };
	}
	if (best.score < 0.5 || best.at < 0) return "";
	const shown = (lines[best.at] ?? "").trim().slice(0, 90);
	return `. Line ${best.at + 1} is the closest: ${JSON.stringify(shown)} — edit by line with offset/limit if that is the one`;
}

export const editor: AppDef = {
	name: "editor",
	summary: "every file you have read or changed, shown together; the OS puts them here, you never open them yourself",
	// A file worth opening is worth more than a dozen lines of it; below that the
	// pane is a tease, and the name plus a way back is more use.
	defaults: { budget: 2600, anchor: "top", minContent: 900 },

	collapsed(win) {
		const list = tabs(win);
		const names = list.map((tab) => basename(tab.path));
		const shown = names.slice(0, 6).join(", ") + (names.length > 6 ? `, +${names.length - 6} more` : "");
		return list.length
			? `${list.length} file(s) open — ${shown}; no room to show them, \`read\` one to bring it back`
			: "(no file open)";
	},

	open(_arg, win) {
		win.state.tabs = [];
		win.state.current = 0;
		refresh(win);
	},

	close(target, win) {
		return closeFile(win, target);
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
		const all = views(tabs(win));
		if (!all.length) return ["(no file open)"];
		const index = currentView(win, all);
		// Fold the oldest files to a line before shrinking everyone to a sliver.
		//
		// Sharing the budget between every open file has two costs, and the second
		// one was invisible. Six files each get a sixth, which is often too little
		// of any of them to be worth reading — and every new file rewrites all the
		// others, which on a prefix-only cache throws away the whole screen behind
		// the editor. Measured: reading six files in turn drove the reusable prefix
		// from 19% down to 5%, and it never reached more than 22 bytes into this
		// window.
		//
		// So a file that cannot be afforded folds to one line naming it, and stays
		// folded — the same rule the terminal uses for old commands, and the same
		// reason. Three whole files and three labels beat six slivers, and the
		// labels never move. Reading or editing a folded file unfolds it: the
		// agent's own action is allowed to cost a repaint, budget arithmetic is not.
		const usable = Math.max(MIN_PANE_TOKENS * all.length, win.budget - TITLE_ALLOWANCE);
		settleFolding(all, index, usable);
		const budgets = paneBudgets(all, usable);
		const out: string[] = [];
		all.forEach((view, i) => {
			if (view.tab.folded && i !== index) {
				if (i > 0) out.push("");
				const name = basename(view.tab.path);
				out.push(`[${name}] ${view.tab.lines.length} line(s), folded — \`read ${name}\` to open it again`);
				return;
			}
			const before = all[i - 1];
			// Between two regions of one file, say how much was skipped — a gap the
			// agent chose is not the same as content the budget cut off.
			if (before?.tab === view.tab) out.push(gapMarker(before.span, view.span));
			else if (i > 0) out.push("");
			// `scroll_window` slides the region the agent is looking at over the
			// file, keeping its length — the same thing scrolling one pane of a
			// split window does. Any read or edit re-anchors it (refresh resets).
			out.push(...renderView(i === index ? shifted(view, win.scroll) : view, i === index, budgets[i] as number));
		});
		return out;
	},

	status(win) {
		// Nothing while files are open. The count and the current file's name both
		// moved on every read, in a title bar that sits in front of every pane —
		// and each pane already names itself. Measured: reading six files in turn
		// drove the reusable prefix from 19% to 5%, and it died in this one line.
		return tabs(win).length ? "" : "no files";
	},
};
