/** files — one window per question asked of the filesystem.
 *
 * No tools and no cursor. `ls` names a path and the OS shows the result here;
 * there is nothing to select, because nothing downstream needs a selection —
 * `read`, `write` and `edit` all name their own file.
 *
 * One window per query, not one window for the app. A single window meant every
 * search overwrote the last one: the prompt promised that matches "stay there",
 * and they stayed exactly until the next `grep`, so an agent comparing two
 * searches had to re-run the first. It was also the worst shape for the cache —
 * a window that is rewritten in place costs its whole self every time, where one
 * that is only ever added to costs nothing it has already been paid for.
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
	win.state.query = `ls ${path}`;
	win.title = `${label(root, path)}/`;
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

// Glob to regexp, for the shapes an agent actually types: `*.py`, `src/**`,
// and `**` followed by a slash and a name. Written as a line comment because
// the patterns themselves would close a block one.
function globToRe(glob: string): RegExp {
	let out = "";
	for (let i = 0; i < glob.length; i += 1) {
		const ch = glob[i] as string;
		if (ch === "*") {
			if (glob[i + 1] === "*") {
				// `**/` spans directories; a trailing `**` spans the rest.
				out += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
				i += glob[i + 2] === "/" ? 2 : 1;
			} else out += "[^/]*";
		} else if (ch === "?") out += "[^/]";
		else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	}
	// A bare `*.py` should match at any depth, the way every shell and agent tool
	// treats it — otherwise the filter silently matches nothing below the root.
	const anchored = glob.includes("/") ? out : `(?:.*/)?${out}`;
	return new RegExp(`^${anchored}$`);
}

/** Files under `path`, depth-first, skipping the directories nobody means to search. */
function walkFiles(path: string, onFile: (p: string) => boolean): void {
	const visit = (p: string): boolean => {
		let stat;
		try {
			stat = statSync(p);
		} catch {
			return true;
		}
		if (stat.isDirectory()) {
			if (SKIP.has(basename(p))) return true;
			let names: string[];
			try {
				names = readdirSync(p).sort();
			} catch {
				return true;
			}
			for (const name of names) {
				if (name.startsWith(".") && name !== ".env") continue;
				if (!visit(join(p, name))) return false;
			}
			return true;
		}
		if (!stat.isFile() || stat.size > 2_000_000) return true;
		return onFile(p);
	};
	visit(path);
}

export interface GrepOptions {
	/** Lines of context on each side of a match, as `grep -C`. */
	context?: number;
	/** Only search files whose path matches this glob, as `grep --include`. */
	include?: string;
	/** `lines` (default), `files` — just the names, `count` — just the totals. */
	mode?: "lines" | "files" | "count";
}

/**
 * Search files, in the shape the model already knows.
 *
 * The first version took a pattern and a path and nothing else, so an agent that
 * wanted `grep -rn foo --include=*.py -A3` — which is what agents type, because
 * it is what they were trained on — could not say it, and dropped to `sh`
 * instead. Every such drop is a round trip the window manager never sees and
 * cannot lay out. Matching the conventional surface is not a concession; it is
 * how the results end up somewhere the harness can render them.
 */
export function grepFiles(
	win: WindowState,
	pattern: string,
	path: string,
	root: string,
	options: GrepOptions = {},
): string {
	if (!existsSync(path)) throw new Error(`no such path: ${path}`);
	let re: RegExp;
	try {
		re = new RegExp(pattern);
	} catch {
		re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	}
	const include = options.include ? globToRe(options.include) : null;
	const around = Math.max(0, Math.min(options.context ?? 0, 20));
	const mode = options.mode ?? "lines";

	const out: string[] = [];
	const perFile: { rel: string; n: number }[] = [];
	let scanned = 0;
	let matches = 0;

	walkFiles(path, (p) => {
		const rel = relative(root, p) || basename(p);
		if (include && !include.test(rel)) return true;
		let body: string;
		try {
			body = readFileSync(p, "utf8");
		} catch {
			return true;
		}
		if (body.indexOf(String.fromCharCode(0)) >= 0) return true; // binary
		scanned += 1;
		const lines = body.split("\n");
		const hit: number[] = [];
		lines.forEach((line, i) => {
			if (re.test(line)) hit.push(i);
		});
		if (!hit.length) return true;
		matches += hit.length;
		perFile.push({ rel, n: hit.length });
		if (mode !== "lines") return out.length < GREP_CAP;

		// Context turns "there is a match at line 40" into "here is what line 40
		// is inside", which is the read the agent would otherwise spend a step on.
		const wanted = new Set<number>();
		for (const i of hit) for (let j = i - around; j <= i + around; j += 1) if (j >= 0 && j < lines.length) wanted.add(j);
		let previous = -2;
		for (const i of [...wanted].sort((a, b) => a - b)) {
			if (out.length >= GREP_CAP) break;
			if (around && previous >= 0 && i > previous + 1) out.push("--");
			const marker = hit.includes(i) ? ":" : "-";
			out.push(`${rel}:${i + 1}${marker} ${lines[i]?.trim().slice(0, 200) ?? ""}`);
			previous = i;
		}
		return out.length < GREP_CAP;
	});

	win.state.mode = "match";
	win.state.cwd = statSync(path).isDirectory() ? path : dirname(path);
	win.state.root = root;
	const flags = [options.include ? `--include ${options.include}` : "", around ? `-C${around}` : ""].filter(Boolean);
	win.title = `grep "${pattern}"${flags.length ? ` ${flags.join(" ")}` : ""}`;
	win.state.query = `grep ${pattern} ${path} ${flags.join(" ")} ${mode}`;

	let body: string;
	if (!matches) body = `(no match for "${pattern}" in ${scanned} file(s))`;
	else if (mode === "files") body = perFile.map((f) => f.rel).join("\n");
	else if (mode === "count") body = perFile.map((f) => `${f.rel}: ${f.n}`).join("\n");
	else body = out.join("\n");
	const capped = out.length >= GREP_CAP;
	replaceBuffer(win, body);
	win.scroll = 0;
	return (
		`${matches}${capped ? "+" : ""} match(es) in ${perFile.length} of ${scanned} file(s)` +
		`; \`ls\` returns to the listing`
	);
}

/** Files whose path matches a glob — the "where does this live" question. */
export function globFiles(win: WindowState, glob: string, path: string, root: string): string {
	if (!existsSync(path)) throw new Error(`no such path: ${path}`);
	const re = globToRe(glob);
	const found: string[] = [];
	walkFiles(path, (p) => {
		const rel = relative(root, p) || basename(p);
		if (re.test(rel)) found.push(rel);
		return found.length < GREP_CAP;
	});
	win.state.mode = "match";
	win.state.cwd = statSync(path).isDirectory() ? path : dirname(path);
	win.state.root = root;
	win.state.query = `glob ${glob} ${path}`;
	win.title = `glob "${glob}"`;
	replaceBuffer(win, found.length ? found.join("\n") : `(no file matching "${glob}")`);
	win.scroll = 0;
	return `${found.length} file(s) matching "${glob}"; \`ls\` returns to the listing`;
}

export const files: AppDef = {
	name: "files",
	summary: "listings and search results; `ls`, `glob` and `grep` each open a window of their own",
	defaults: { budget: 300, anchor: "top" },

	collapsed(win) {
		return `${win.lines.length} line(s) — no room to show them; \`focus ${win.id}\` to bring them back`;
	},

	open(arg, win, ctx) {
		showDir(win, arg?.trim() || ctx.workdir, ctx.workdir);
	},

	// No chrome. It printed the directory a second time under a title bar that
	// already said it — and being redrawn on every render, in a window whose
	// content had not changed, it was the one line that could cost the window its
	// cache entry.

	status(win) {
		return `${win.lines.length} ${stateString(win, "mode") === "match" ? "match(es)" : "entries"}`;
	},
};
