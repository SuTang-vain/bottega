/** files — a file manager with a selection cursor.
 *
 * Like the editor, most of its tools have no object. `files_delete` deletes
 * *whatever is selected*; `files_open` opens it. Only `files_select` names
 * anything, because naming the thing you point at is what selecting *is*.
 *
 * This is the entry point to the editor: opening a file here does not render it
 * here, it sends it to an `editor` window as a new tab — one app handing an
 * object to another, which is the part of an OS that a flat tool list has no
 * way to express.
 *
 * In-window layout:
 *
 *     ─── w2 files · col 2 · 6 entries ───
 *     ~/basket · 1 dir, 4 files              ← chrome: where you are
 *       ..
 *     ▸ data.py            1.1 KB            ← ▸ is the selection
 *       main.py            412 B
 */

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { Type, type Tool } from "@earendil-works/pi-ai";
import { slice } from "../render.ts";
import { replaceBuffer, type WindowState } from "../workspace.ts";
import { openTab, relativeTo } from "./editor.ts";
import { stateNumber, stateString, type AppCtx, type AppDef, type RunCtx } from "./index.ts";

interface Entry {
	name: string;
	dir: boolean;
	size: number;
}

function human(size: number): string {
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function scan(cwd: string): Entry[] {
	const entries: Entry[] = readdirSync(cwd)
		.filter((name) => !name.startsWith("."))
		.map((name) => {
			const stat = statSync(join(cwd, name));
			return { name, dir: stat.isDirectory(), size: stat.size };
		})
		// Directories first, then alphabetical — the order a person expects, and
		// a stable one, which matters because the cursor is an index into it.
		.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
	return [{ name: "..", dir: true, size: 0 }, ...entries];
}

function entries(win: WindowState): Entry[] {
	const value = win.state.entries;
	return Array.isArray(value) ? (value as Entry[]) : [];
}

function cursor(win: WindowState): number {
	return Math.max(0, Math.min(entries(win).length - 1, stateNumber(win, "cursor", 0)));
}

function selected(win: WindowState): Entry {
	const entry = entries(win)[cursor(win)];
	if (!entry) throw new Error("nothing is selected in this file manager");
	return entry;
}

function selectedPath(win: WindowState): string {
	return join(stateString(win, "cwd"), selected(win).name);
}

/** Where we are, shortened against the workspace root — absolute paths eat the chrome. */
function label(win: WindowState): string {
	const root = stateString(win, "root");
	const cwd = stateString(win, "cwd");
	const rel = root ? relativeTo(root, cwd) : cwd;
	return rel === cwd && root ? basename(cwd) : rel || basename(cwd);
}

function goTo(win: WindowState, cwd: string): void {
	win.state.cwd = cwd;
	win.state.cursor = 1;
	win.title = label(win);
	refresh(win);
}

/** Re-read the directory and redraw. Keeps the cursor on the same name if it can. */
function refresh(win: WindowState, keepName?: string): void {
	const cwd = stateString(win, "cwd");
	const list = scan(cwd);
	win.state.entries = list;
	if (keepName) {
		const at = list.findIndex((entry) => entry.name === keepName);
		if (at >= 0) win.state.cursor = at;
	}
	win.state.cursor = Math.max(0, Math.min(list.length - 1, stateNumber(win, "cursor", 0)));
	const here = cursor(win);
	replaceBuffer(
		win,
		list
			.map((entry, i) => {
				const mark = i === here ? "▸" : " ";
				const name = entry.dir ? `${entry.name}/` : entry.name;
				return `${mark} ${name.padEnd(28)} ${entry.dir ? "" : human(entry.size)}`.trimEnd();
			})
			.join("\n"),
	);
	// Keep the selection on screen; the cursor is useless if you cannot see it.
	const shown = slice(win).lines.length || 1;
	if (here < win.scroll || here >= win.scroll + shown) {
		win.scroll = Math.max(0, here - Math.floor(shown / 2));
	}
}

/**
 * Find the editor window to hand a file to, opening one if there is none.
 * A file manager that could not reach the editor would not be a file manager.
 */
async function editorWindow(ctx: RunCtx): Promise<WindowState> {
	return ctx.ws.windows.find((win) => win.app === "editor") ?? (await ctx.openWindow("editor"));
}

const TOOLS: Tool[] = [
	{
		name: "files_select",
		description:
			"Move the selection to an entry in the current directory, by name. Everything else in this app acts on " +
			"whatever is selected, so this is how you aim.",
		parameters: Type.Object({ name: Type.String({ description: "Entry name as listed, without the trailing /." }) }),
	},
	{
		name: "files_open",
		description:
			"Open THE SELECTED entry. A directory is entered; a file is opened as a new tab in an editor window " +
			"(one is created if you have none) and that window takes focus.",
		parameters: Type.Object({}),
	},
	{
		name: "files_up",
		description: "Go to the parent directory.",
		parameters: Type.Object({}),
	},
	{
		name: "files_new",
		description: "Create an empty file in the current directory and select it.",
		parameters: Type.Object({ name: Type.String({ description: "File name to create." }) }),
	},
	{
		name: "files_rename",
		description: "Rename THE SELECTED entry.",
		parameters: Type.Object({ to: Type.String({ description: "New name, in the same directory." }) }),
	},
	{
		name: "files_delete",
		description: "Delete THE SELECTED entry. Check the selection first — this takes no name and does not ask.",
		parameters: Type.Object({}),
	},
];

export const files: AppDef = {
	name: "files",
	summary: "a file manager with a selection cursor (▸); its tools act on whatever is selected",
	defaults: { budget: 300, anchor: "top" },
	tools: TOOLS,

	open(arg, win, ctx) {
		const cwd = arg?.trim() ? (isAbsolute(arg.trim()) ? arg.trim() : resolve(ctx.workdir, arg.trim())) : ctx.workdir;
		if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`not a directory: ${cwd}`);
		win.state.root = ctx.workdir;
		goTo(win, cwd);
	},

	chrome(win) {
		const list = entries(win).slice(1);
		const dirs = list.filter((entry) => entry.dir).length;
		return [`${label(win)}/ · ${dirs} dir, ${list.length - dirs} file(s)`];
	},

	status(win) {
		return `${Math.max(0, entries(win).length - 1)} entries`;
	},

	async run(name, args, ctx) {
		const win = ctx.win;
		const cwd = stateString(win, "cwd");

		if (name === "files_select") {
			const wanted = String(args.name ?? "").replace(/\/$/, "");
			const at = entries(win).findIndex((entry) => entry.name === wanted);
			if (at < 0) {
				throw new Error(
					`no entry '${wanted}' here (this directory has: ${entries(win)
						.slice(1)
						.map((entry) => entry.name)
						.join(", ")})`,
				);
			}
			win.state.cursor = at;
			refresh(win);
			return `selected ${wanted}`;
		}

		if (name === "files_open") {
			const entry = selected(win);
			const target = selectedPath(win);
			if (entry.dir) {
				const next = entry.name === ".." ? dirname(cwd) : target;
				goTo(win, next);
				return `entered ${label(win)}/`;
			}
			const editor = await editorWindow(ctx);
			const note = openTab(editor, target);
			ctx.ws.focus(editor.id);
			return `${note} (${editor.id})`;
		}

		if (name === "files_up") {
			goTo(win, dirname(cwd));
			return `moved up to ${label(win)}/`;
		}

		if (name === "files_new") {
			const fileName = String(args.name ?? "").trim();
			if (!fileName) throw new Error("files_new needs a name");
			const target = join(cwd, fileName);
			if (existsSync(target)) throw new Error(`${fileName} already exists`);
			mkdirSync(dirname(target), { recursive: true });
			writeFileSync(target, "");
			refresh(win, fileName);
			return `created ${fileName}`;
		}

		if (name === "files_rename") {
			const entry = selected(win);
			if (entry.name === "..") throw new Error("cannot rename the parent directory entry");
			const to = String(args.to ?? "").trim();
			if (!to) throw new Error("files_rename needs a new name");
			renameSync(selectedPath(win), join(cwd, to));
			refresh(win, to);
			return `renamed ${entry.name} to ${to}`;
		}

		if (name === "files_delete") {
			const entry = selected(win);
			if (entry.name === "..") throw new Error("cannot delete the parent directory entry");
			rmSync(selectedPath(win), { recursive: true, force: true });
			refresh(win);
			return `deleted ${entry.name}`;
		}

		throw new Error(`files: unknown tool '${name}'`);
	},
};
