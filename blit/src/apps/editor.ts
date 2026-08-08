/** editor — a multi-tab text editor.
 *
 * Every editing tool here is deliberately missing its object. There is no
 * `path` parameter on `editor_replace`; it edits *the current tab*, the same way
 * a keystroke in a real editor lands wherever the cursor is. That is the point
 * of the experiment: the addressing that a normal `edit_file(path, old, new)`
 * carries in its arguments has been moved into the UI, and the model has to
 * track it by reading the tab bar.
 *
 * In-window layout — the app's own business, not the window manager's:
 *
 *     ─── w3 editor · #3 · 3 tabs · ~780/900 tok ───        ← WM title bar
 *     [data.py] main.py(18) SPEC.md(16)               ┐
 *     ┄ SPEC.md ln 7-14/16 (+2) ┄                     │ chrome: fixed,
 *     ┄ - the report lists lines most expensive first │ never scrolls
 *     ┄ …                                             ┘
 *      17│def line_total(quantity, price):            ← the current tab
 *      18│    return quantity * price
 *
 * A human editor renders only the tab you are looking at, because a person has
 * one pair of eyes. Copying that here was a mistake that showed up immediately
 * in a real run: asked to check an implementation against a spec, the agent
 * could see only one of them and spent eighteen steps flipping between the two
 * tabs. Background tabs now peek at wherever they were last left, so the agent
 * parks each document on the part that matters and reads them together.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { Type, type Tool } from "@earendil-works/pi-ai";
import type { WindowState } from "../workspace.ts";
import { takeWithin } from "../render.ts";
import { stateNumber, type AppDef, type RunCtx } from "./index.ts";

/** Tokens of each background tab shown by default. */
const DEFAULT_PEEK = 120;

/** Tokens the current tab keeps whatever the peek settings say. */
const MIN_CURRENT_TOKENS = 200;

interface Tab {
	path: string;
	lines: string[];
	scroll: number;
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
	return Math.max(0, Math.min(list.length - 1, stateNumber(win, "current", 0)));
}

function current(win: WindowState): Tab {
	const tab = tabs(win)[currentIndex(win)];
	if (!tab) throw new Error("no file is open in this editor — open one from a `files` window");
	return tab;
}

/** Shorten an absolute path against the workspace's working directory. */
export function relativeTo(workdir: string, path: string): string {
	const rel = relative(workdir, path);
	return rel && !rel.startsWith("..") ? rel : path;
}

/** Rebuild the visible buffer from the current tab. */
function refresh(win: WindowState): void {
	const index = currentIndex(win);
	const tab = tabs(win)[index];
	if (!tab) {
		win.lines = ["[no file open — open one from a `files` window]"];
		win.title = "(empty)";
		win.scroll = 0;
		return;
	}
	const width = String(Math.max(1, tab.lines.length)).length;
	win.lines = tab.lines.map((line, i) => `${String(i + 1).padStart(width)}│${line.replace(/\t/g, "    ")}`);
	win.title = basename(tab.path);
	win.scroll = Math.max(0, Math.min(tab.scroll, Math.max(0, tab.lines.length - 1)));
}

/** Open a file as a tab, or focus it if it is already open. Returns its name. */
export function openTab(win: WindowState, path: string): string {
	const list = tabs(win);
	const existing = list.findIndex((tab) => tab.path === path);
	if (existing >= 0) {
		win.state.current = existing;
		refresh(win);
		return `${basename(path)} was already open — switched to it`;
	}
	if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`not a readable file: ${path}`);
	list.push({ path, lines: readFileSync(path, "utf8").split("\n"), scroll: 0 });
	win.state.current = list.length - 1;
	refresh(win);
	return `opened ${basename(path)} (${list[list.length - 1]?.lines.length ?? 0} lines) in a new tab`;
}

/**
 * Tokens each background tab actually gets.
 *
 * The current tab keeps half the window, or a floor, whichever is larger:
 * handing the peek everything it asks for starves the file actually being
 * edited. The caller reports the effective number — silently capping a request
 * is how a model ends up asking for the same thing over and over.
 */
function peekBudget(win: WindowState, wanted: number, others: number): number {
	if (wanted <= 0 || others <= 0) return 0;
	const spare = win.budget - Math.max(MIN_CURRENT_TOKENS, Math.ceil(win.budget / 2));
	return Math.max(0, Math.min(wanted, Math.floor(spare / others)));
}

/**
 * Write a tab back to its file.
 *
 * Every edit does this, immediately. A separate `editor_save` was a faithful
 * copy of a real editor and a bad idea here: a model that makes the right edit
 * and then forgets the second call has changed nothing at all, which is exactly
 * what happened. Editing is saving.
 */
function save(tab: Tab): void {
	mkdirSync(dirname(tab.path), { recursive: true });
	writeFileSync(tab.path, tab.lines.join("\n"));
}

/** Remember where the current tab was scrolled before leaving it. */
function stash(win: WindowState): void {
	const tab = tabs(win)[currentIndex(win)];
	if (tab) tab.scroll = win.scroll;
}

const TOOLS: Tool[] = [
	{
		name: "editor_tab",
		description:
			"Switch the editor to another open tab, by file name or 1-based index. Everything you edit afterwards " +
			"applies to that tab.",
		parameters: Type.Object({ tab: Type.String({ description: "File name (e.g. 'data.py') or index (e.g. '2')." }) }),
	},
	{
		name: "editor_close_tab",
		description: "Close the current tab. Its file keeps every edit you made — editing saves.",
		parameters: Type.Object({}),
	},
	{
		name: "editor_replace",
		description:
			"Replace an exact snippet in THE CURRENT TAB. There is no path argument — check the tab bar to be sure " +
			"the right file is current. The file is written immediately — editing is saving.",
		parameters: Type.Object({
			old: Type.String({ description: "Exact text to replace; must occur once unless all is set." }),
			new: Type.String({ description: "Replacement text." }),
			all: Type.Optional(Type.Boolean({ description: "Replace every occurrence." })),
		}),
	},
	{
		name: "editor_insert",
		description: "Insert text into the current tab after a given line (0 inserts at the top).",
		parameters: Type.Object({
			after_line: Type.Number({ description: "Insert after this 1-based line; 0 for the very top." }),
			text: Type.String({ description: "Text to insert; may be multiple lines." }),
		}),
	},
	{
		name: "editor_delete_lines",
		description: "Delete a 1-based inclusive line range from the current tab.",
		parameters: Type.Object({
			from: Type.Number({ description: "First line to delete." }),
			to: Type.Optional(Type.Number({ description: "Last line to delete; defaults to `from`." })),
		}),
	},
	{
		name: "editor_goto",
		description:
			"Scroll the current tab so a line is at the top. A tab keeps this position when you switch away, and " +
			"that is where its background peek shows from — so this is how you aim what a background tab reveals.",
		parameters: Type.Object({ line: Type.Number({ description: "1-based line number." }) }),
	},
	{
		name: "editor_peek",
		description:
			"How many lines of each background tab to show under the tab bar. 0 hides them (cheapest); more lets you " +
			"read several files at once without switching tabs.",
		parameters: Type.Object({ lines: Type.Number({ description: "Lines per background tab, 0-20." }) }),
	},
];

export const editor: AppDef = {
	name: "editor",
	summary:
		"a multi-tab text editor; editing tools act on the CURRENT tab (in [brackets]); background tabs\n    peek under the tab bar, so several files can be read at once",
	defaults: { budget: 900, anchor: "top" },
	tools: TOOLS,

	open(arg, win, ctx) {
		win.state.tabs = [];
		win.state.current = 0;
		if (arg?.trim()) {
			openTab(win, isAbsolute(arg.trim()) ? arg.trim() : resolve(ctx.workdir, arg.trim()));
		} else {
			refresh(win);
		}
	},

	/**
	 * The tab bar, plus a peek at every background tab.
	 *
	 * Showing only the current tab is what a human editor does, and it is wrong
	 * here: an agent comparing a spec against an implementation needs both at
	 * once, and with only one rendered it will flip between tabs forever instead
	 * — which is exactly what happened before this existed. A background tab
	 * peeks at wherever it was last left (`editor_goto` then switch away to aim
	 * it), so the agent parks each document on the part that matters and reads
	 * them side by side.
	 *
	 * The peek is charged honestly: it lives in chrome, so it eats the window's
	 * row budget, and the current tab is always guaranteed half the window.
	 */
	chrome(win) {
		const list = tabs(win);
		if (!list.length) return ["(no tabs)"];
		const index = currentIndex(win);
		const bar = list
			.map((tab, i) => {
				const name = basename(tab.path);
				return i === index ? `[${name}]` : `${name}(${tab.lines.length})`;
			})
			.join(" ");

		const peek = stateNumber(win, "peek", DEFAULT_PEEK);
		const others = list.filter((_, i) => i !== index);
		const each = peekBudget(win, peek, others.length);
		if (each <= 0) return [bar];

		const out = [bar];
		for (const tab of others) {
			const from = Math.max(0, Math.min(tab.scroll, Math.max(0, tab.lines.length - 1)));
			const shown = takeWithin(tab.lines.slice(from), each);
			const rest = tab.lines.length - from - shown.length;
			out.push(`┄ ${basename(tab.path)} ln ${from + 1}-${from + shown.length}/${tab.lines.length}${rest > 0 ? ` (+${rest} more)` : ""} ┄`);
			for (const line of shown) out.push(`┄ ${line}`);
		}
		return out;
	},

	status(win) {
		const list = tabs(win);
		if (!list.length) return "no tabs";
		return `${list.length} tab${list.length > 1 ? "s" : ""}`;
	},

	run(name, args, ctx) {
		const win = ctx.win;
		// The window manager's `scroll_window` moves `win.scroll` directly, and
		// `refresh` restores the view from `tab.scroll`. Without this the two
		// fight: every editor tool would silently undo the agent's last scroll,
		// which reads as a window that refuses to move.
		stash(win);

		if (name === "editor_tab") {
			const list = tabs(win);
			if (!list.length) throw new Error("no tabs are open");
			const wanted = String(args.tab ?? "").trim();
			const asIndex = Number(wanted);
			let target = Number.isInteger(asIndex) && asIndex >= 1 && asIndex <= list.length ? asIndex - 1 : -1;
			if (target < 0) target = list.findIndex((tab) => basename(tab.path) === wanted);
			if (target < 0) target = list.findIndex((tab) => tab.path.endsWith(wanted));
			if (target < 0) {
				throw new Error(`no tab '${wanted}' (open: ${list.map((tab) => basename(tab.path)).join(", ")})`);
			}
			stash(win);
			win.state.current = target;
			refresh(win);
			return `switched to ${basename(list[target]?.path ?? "")}`;
		}

		if (name === "editor_close_tab") {
			const list = tabs(win);
			const index = currentIndex(win);
			const tab = list[index];
			if (!tab) throw new Error("no tabs are open");
			list.splice(index, 1);
			win.state.current = Math.max(0, Math.min(list.length - 1, index));
			refresh(win);
			return `closed ${basename(tab.path)}`;
		}

		if (name === "editor_replace") {
			const tab = current(win);
			const oldText = String(args.old ?? "");
			const newText = String(args.new ?? "");
			const body = tab.lines.join("\n");
			const count = oldText ? body.split(oldText).length - 1 : 0;
			if (count === 0) {
				throw new Error(`that text is not in ${basename(tab.path)} — read the window and check the current tab`);
			}
			if (count > 1 && args.all !== true) throw new Error(`that text occurs ${count} times; add context or set all`);
			const next = args.all === true ? body.split(oldText).join(newText) : body.replace(oldText, newText);
			tab.lines = next.split("\n");
			save(tab);
			refresh(win);
			return `replaced ${args.all === true ? count : 1} occurrence(s) in ${basename(tab.path)}`;
		}

		if (name === "editor_insert") {
			const tab = current(win);
			const after = Math.max(0, Math.min(tab.lines.length, Math.round(Number(args.after_line ?? 0))));
			const inserted = String(args.text ?? "").split("\n");
			tab.lines.splice(after, 0, ...inserted);
			save(tab);
			refresh(win);
			return `inserted ${inserted.length} line(s) after line ${after} of ${basename(tab.path)}`;
		}

		if (name === "editor_delete_lines") {
			const tab = current(win);
			const from = Math.max(1, Math.round(Number(args.from ?? 1)));
			const to = Math.max(from, Math.round(Number(args.to ?? from)));
			if (from > tab.lines.length) throw new Error(`${basename(tab.path)} has only ${tab.lines.length} lines`);
			const removed = tab.lines.splice(from - 1, to - from + 1).length;
			save(tab);
			refresh(win);
			return `deleted ${removed} line(s) from ${basename(tab.path)}`;
		}

		if (name === "editor_peek") {
			if (args.tokens === undefined) {
				// This parameter was once called `lines`. Quietly defaulting a missing
				// value set the peek to something the agent never asked for.
				throw new Error("editor_peek takes `tokens` (per background tab), not `lines`");
			}
			const lines = Math.max(0, Math.min(600, Math.round(Number(args.tokens))));
			win.state.peek = lines;
			if (!lines) return "background tabs hidden";
			const others = Math.max(0, tabs(win).length - 1);
			if (!others) return `peek set to ${lines} tokens — it applies once you have more than one tab open`;
			const effective = peekBudget(win, lines, others);
			return effective < lines
				? `background tabs get ~${effective} tokens each — ${lines} does not fit in this window's ` +
						`${win.budget}-token budget, \`resize\` it bigger for more`
				: `background tabs now show ~${effective} tokens each`;
		}

		if (name === "editor_goto") {
			const tab = current(win);
			const line = Math.max(1, Math.min(tab.lines.length, Math.round(Number(args.line ?? 1))));
			tab.scroll = line - 1;
			win.scroll = tab.scroll;
			return `scrolled ${basename(tab.path)} to line ${line}`;
		}

		throw new Error(`editor: unknown tool '${name}'`);
	},
};
