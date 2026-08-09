/** files — a directory listing, rendered.
 *
 * No tools and no cursor. `ls` names a path and the OS shows the result here;
 * there is nothing to select, because nothing downstream needs a selection —
 * `read`, `write` and `edit` all name their own file.
 *
 * The earlier version had a `▸` cursor that every other files tool aimed at, to
 * test whether a model can track UI state instead of stating an address. It
 * can — every run aimed correctly — but it cost a step per aim, and steps were
 * what this harness was losing on.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { replaceBuffer, type WindowState } from "../workspace.ts";
import { relativeTo } from "./editor.ts";
import { stateString, type AppDef } from "./index.ts";

function human(size: number): string {
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function label(root: string, path: string): string {
	const rel = relativeTo(root, path);
	return rel === path ? basename(path) : rel || ".";
}

/** Show a directory. Directories first, then alphabetical. */
export function showDir(win: WindowState, path: string, root: string): string {
	if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`not a directory: ${path}`);
	const entries = readdirSync(path)
		.filter((name) => !name.startsWith("."))
		.map((name) => {
			const stat = statSync(join(path, name));
			return { name, dir: stat.isDirectory(), size: stat.size };
		})
		.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));

	win.state.cwd = path;
	win.state.root = root;
	win.state.mode = "list";
	win.title = label(root, path);
	replaceBuffer(
		win,
		entries.length
			? entries
					.map((e) => `${(e.dir ? `${e.name}/` : e.name).padEnd(30)} ${e.dir ? "" : human(e.size)}`.trimEnd())
					.join("\n")
			: "(empty directory)",
	);
	return `${entries.length} entries in ${label(root, path)}/`;
}

/**
 * Search files for a pattern, rendering the matches into this window.
 *
 * A search result is the same kind of thing as a directory listing — a
 * navigable, file-anchored list — so it belongs in the files window rather than
 * a transcript blob. The window has two modes: `list` (from `ls`) and `match`
 * (from `grep`); `ls` switches back. Recursive, respecting .gitignore-ish noise
 * by skipping dot-dirs and node_modules, capped so one broad pattern cannot
 * flood the screen.
 */
const GREP_CAP = 300;
const SKIP = new Set([".git", "node_modules", ".cache", "__pycache__"]);

export function grepFiles(win: WindowState, pattern: string, path: string, root: string): string {
	if (!existsSync(path)) throw new Error(`no such path: ${path}`);
	let re: RegExp;
	try {
		re = new RegExp(pattern);
	} catch {
		re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	}
	const hits: string[] = [];
	let scanned = 0;
	const walk = (p: string): void => {
		if (hits.length >= GREP_CAP) return;
		const stat = statSync(p);
		if (stat.isDirectory()) {
			if (SKIP.has(basename(p))) return;
			for (const name of readdirSync(p)) {
				if (name.startsWith(".") && name !== ".env") continue;
				walk(join(p, name));
				if (hits.length >= GREP_CAP) return;
			}
			return;
		}
		if (!stat.isFile() || stat.size > 2_000_000) return;
		scanned += 1;
		let body: string;
		try {
			body = readFileSync(p, "utf8");
		} catch {
			return;
		}
		if (body.indexOf(String.fromCharCode(0)) >= 0) return; // binary
		const rel = relative(root, p) || basename(p);
		body.split("\n").forEach((line, i) => {
			if (hits.length < GREP_CAP && re.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 200)}`);
		});
	};
	walk(path);

	win.state.mode = "match";
	win.state.cwd = statSync(path).isDirectory() ? path : dirname(path);
	win.state.root = root;
	win.title = `grep "${pattern}"`;
	const capped = hits.length >= GREP_CAP;
	replaceBuffer(win, hits.length ? hits.join("\n") : `(no match for "${pattern}" in ${scanned} file(s))`);
	win.scroll = 0;
	return `${hits.length}${capped ? "+" : ""} match(es) for "${pattern}" across ${scanned} file(s); \`ls\` returns to the listing`;
}

export const files: AppDef = {
	name: "files",
	summary: "a directory listing, wherever `ls` last pointed",
	defaults: { budget: 300, anchor: "top" },

	open(arg, win, ctx) {
		showDir(win, arg?.trim() || ctx.workdir, ctx.workdir);
	},

	chrome(win) {
		const where = `${label(stateString(win, "root"), stateString(win, "cwd"))}/`;
		return [stateString(win, "mode") === "match" ? `${where}  ·  ${win.title}` : where];
	},

	status(win) {
		return `${win.lines.length} entries`;
	},
};
