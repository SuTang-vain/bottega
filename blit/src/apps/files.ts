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

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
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
	win.title = label(root, path);
	replaceBuffer(
		win,
		entries.length
			? entries
					.map((e) => `${(e.dir ? `${e.name}/` : e.name).padEnd(30)} ${e.dir ? "" : human(e.size)}`.trimEnd())
					.join("\n")
			: "(empty directory)",
	);
	const dirs = entries.filter((e) => e.dir).length;
	return `${entries.length} entries in ${label(root, path)}/`;
}

export const files: AppDef = {
	name: "files",
	summary: "a directory listing, wherever `ls` last pointed",
	defaults: { budget: 300, anchor: "top" },

	open(arg, win, ctx) {
		showDir(win, arg?.trim() || ctx.workdir, ctx.workdir);
	},

	chrome(win) {
		return [`${label(stateString(win, "root"), stateString(win, "cwd"))}/`];
	},

	status(win) {
		return `${win.lines.length} entries`;
	},
};
