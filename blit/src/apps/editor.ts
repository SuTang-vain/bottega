/** editor — the files the agent has touched, rendered.
 *
 * This app contributes no tools. The agent does not open tabs or switch between
 * them; it calls `read`, `write` or `edit` with a path, and the OS puts the
 * result here. What the window shows afterwards — which file, which region — is
 * the OS's decision, and having somewhere to make that decision is the whole
 * point of a state layer.
 *
 * An earlier version made the agent navigate: `files_select`, `files_open`,
 * `editor_tab`, and only then an edit. It measured badly — twice the steps of a
 * plain message-list agent, with one benchmark failure spending ten steps
 * flipping between two tabs — for a reason that is obvious in hindsight. Cost
 * control belongs in the *render*, not in the *interaction*. Making the agent
 * walk to something saves no tokens; it only spends steps.
 *
 *     ─── w4 editor · #3 · data.py · 3 tabs · ln 14-22/35 · ~180/900 tok ───
 *     data.py* main.py(18) SPEC.md(16)
 *      17│def line_total(quantity, unit_price):
 *      18│    return quantity * unit_price      ← where the last edit landed
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, relative } from "node:path";
import { takeWithin } from "../render.ts";
import type { WindowState } from "../workspace.ts";
import { stateNumber, type AppDef } from "./index.ts";

/** Tokens of each background tab shown under the tab bar. */
const DEFAULT_PEEK = 90;

/** Tokens the current tab keeps whatever the peek settings say. */
const MIN_CURRENT_TOKENS = 200;

/** Lines of context shown above the region an operation touched. */
const AROUND = 6;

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

/** Shorten an absolute path against the workspace's working directory. */
export function relativeTo(workdir: string, path: string): string {
	const rel = relative(workdir, path);
	return rel && !rel.startsWith("..") ? rel : path;
}

/** Rebuild the visible buffer from the current tab. */
function refresh(win: WindowState): void {
	const tab = tabs(win)[currentIndex(win)];
	if (!tab) {
		win.lines = ["(no file open)"];
		win.title = "(empty)";
		win.scroll = 0;
		return;
	}
	const width = String(Math.max(1, tab.lines.length)).length;
	win.lines = tab.lines.map((line, i) => `${String(i + 1).padStart(width)}│${line.replace(/\t/g, "    ")}`);
	win.title = basename(tab.path);
	win.scroll = Math.max(0, Math.min(tab.scroll, Math.max(0, tab.lines.length - 1)));
}

/**
 * Show a file, at a line if one matters.
 *
 * Reading the same file twice reuses its tab instead of producing a second
 * copy. The state layer knows they are the same file; a transcript only knows
 * it received two blobs of text.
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

function peekBudget(win: WindowState, wanted: number, others: number): number {
	if (wanted <= 0 || others <= 0) return 0;
	const spare = win.budget - Math.max(MIN_CURRENT_TOKENS, Math.ceil(win.budget / 2));
	return Math.max(0, Math.min(wanted, Math.floor(spare / others)));
}

export const editor: AppDef = {
	name: "editor",
	summary: "the files you have read or changed; the OS puts them here, you never open them yourself",
	defaults: { budget: 900, anchor: "top" },

	open(_arg, win) {
		win.state.tabs = [];
		win.state.current = 0;
		refresh(win);
	},

	/**
	 * The tab bar, plus a peek at every background file.
	 *
	 * A human editor renders only the tab you are looking at, because a person
	 * has one pair of eyes. Copying that failed in a real run: asked to check an
	 * implementation against a spec, the agent could see only one of them and
	 * spent eighteen steps flipping between the two.
	 */
	chrome(win) {
		const list = tabs(win);
		if (!list.length) return [];
		const index = currentIndex(win);
		const bar = list
			.map((tab, i) => (i === index ? `${basename(tab.path)}*` : `${basename(tab.path)}(${tab.lines.length})`))
			.join(" ");

		const others = list.filter((_, i) => i !== index);
		const each = peekBudget(win, stateNumber(win, "peek", DEFAULT_PEEK), others.length);
		if (each <= 0) return [bar];

		const out = [bar];
		for (const tab of others) {
			const from = Math.max(0, Math.min(tab.scroll, Math.max(0, tab.lines.length - 1)));
			const shown = takeWithin(tab.lines.slice(from), each);
			const rest = tab.lines.length - from - shown.length;
			out.push(
				`┄ ${basename(tab.path)} ln ${from + 1}-${from + shown.length}/${tab.lines.length}${rest > 0 ? ` (+${rest} more)` : ""} ┄`,
			);
			for (const line of shown) out.push(`┄ ${line}`);
		}
		return out;
	},

	status(win) {
		const list = tabs(win);
		return list.length ? `${list.length} tab${list.length > 1 ? "s" : ""}` : "no files";
	},
};
