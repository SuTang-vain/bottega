/** The syscalls: what the agent actually does.
 *
 * These are as direct as any conventional agent's tools — `write(path, content)`
 * names its file, `sh(command)` names its command, nothing has to be navigated
 * to. The difference between this harness and a message list is not the action
 * surface, and an earlier version that made it the difference measured badly.
 *
 * The difference is what happens to the *result*. A conventional harness has no
 * state layer, so a tool result has nowhere to live except the transcript, and
 * therefore lives there forever. Here every syscall lands in a window whose
 * state the OS owns, and the context is a render of that state:
 *
 *   read twice        one window, refreshed — not two copies of a file
 *   edit              the window shows the region that changed
 *   sh                a terminal whose scrollback is bounded and scrollable
 *   anything stale    falls off the screen and stops costing anything
 *
 * So the agent is told what happened in one line, and *shown* the consequence.
 */

import { isAbsolute, resolve } from "node:path";
import { type Tool, Type } from "@earendil-works/pi-ai";
import { editFile, pathOf, replaceLines, showFile, writeFile } from "./apps/editor.ts";
import { globFiles, grepFiles, showDir } from "./apps/files.ts";
import type { AppCtx } from "./apps/index.ts";
import { stateString } from "./apps/index.ts";
import { runCommand } from "./apps/terminal.ts";
import type { WindowState, Workspace } from "./workspace.ts";

export const SYSCALLS: Tool[] = [
	{
		name: "read",
		description:
			"Read a file, or part of one. It appears in the editor window and stays there. Reading a second part of " +
			"the same file keeps both — the editor shows each region, with the skipped lines marked — so you never " +
			"lose the first part by looking at the second, and never need to re-read what is already on screen.",
		parameters: Type.Object({
			path: Type.String({ description: "Path, absolute or relative to the working directory." }),
			offset: Type.Optional(Type.Number({ description: "First line to read (1-based). Omit to read the whole file." })),
			limit: Type.Optional(Type.Number({ description: "How many lines to read from `offset`." })),
		}),
	},
	{
		name: "write",
		description: "Write a file, creating or replacing it. The result appears in the editor window.",
		parameters: Type.Object({
			path: Type.String({ description: "Path, absolute or relative to the working directory." }),
			content: Type.String({ description: "The complete file content." }),
		}),
	},
	{
		name: "edit",
		description:
			"Change part of a file, either by exact snippet (`old`) or by line range (`offset`/`limit`) — the line " +
			"numbers are the ones shown in the editor. The window is left showing the region that changed, so no " +
			"separate read is needed to confirm it. Costs the lines you are changing, where `write` costs the whole " +
			"file, so it is the cheaper way to make a small change to a large one.",
		parameters: Type.Object({
			path: Type.String({ description: "Path, absolute or relative to the working directory." }),
			new: Type.String({ description: "Replacement text." }),
			old: Type.Optional(Type.String({ description: "Exact text to replace; must occur once unless `all` is set." })),
			offset: Type.Optional(Type.Number({ description: "First line to replace (1-based), instead of `old`." })),
			limit: Type.Optional(Type.Number({ description: "How many lines from `offset` to replace. Default 1." })),
			all: Type.Optional(Type.Boolean({ description: "With `old`: replace every occurrence." })),
		}),
	},
	{
		name: "ls",
		description: "List a directory in the files window.",
		parameters: Type.Object({
			path: Type.Optional(Type.String({ description: "Directory; defaults to the working directory." })),
		}),
	},
	{
		name: "grep",
		description:
			"Search files for a regular expression, recursively from a path. Results appear in the files window as " +
			"`file:line: text` and stay there, so you can scan them and `read` what matters. Use `context` to see " +
			"the surrounding lines instead of spending a read on them. `ls` returns the window to a listing.",
		parameters: Type.Object({
			pattern: Type.String({ description: "Regular expression to match against each line." }),
			path: Type.Optional(
				Type.String({ description: "File or directory to search; defaults to the working directory." }),
			),
			include: Type.Optional(Type.String({ description: "Only search paths matching this glob, e.g. '*.py'." })),
			context: Type.Optional(Type.Number({ description: "Lines of context on each side of a match, like grep -C." })),
			mode: Type.Optional(
				Type.Union([Type.Literal("lines"), Type.Literal("files"), Type.Literal("count")], {
					description: "'lines' (default), 'files' for names only, 'count' for per-file totals.",
				}),
			),
		}),
	},
	{
		name: "glob",
		description:
			"Find files by path pattern — `**/*.test.ts`, `src/**`, `*.py`. The names appear in the files window. " +
			"Use this to locate a file; use `grep` to search inside them.",
		parameters: Type.Object({
			pattern: Type.String({ description: "Glob pattern matched against paths relative to the working directory." }),
			path: Type.Optional(
				Type.String({ description: "Directory to search under; defaults to the working directory." }),
			),
		}),
	},
	{
		name: "sh",
		description:
			"Run a bash command. Its output goes to the terminal window, which keeps its own working directory " +
			"between commands. Long output is not lost — it scrolls. Several commands in one step are issued at " +
			"once and cannot inform each other, so a command that might change what another is reading belongs in " +
			"a step of its own.",
		parameters: Type.Object({
			command: Type.String({ description: "The command." }),
			timeout_seconds: Type.Optional(Type.Number({ description: "Kill it after this long (default 120)." })),
		}),
	},
];

export function isSyscall(name: string): boolean {
	return SYSCALLS.some((tool) => tool.name === name);
}

function at(ctx: AppCtx, path: string): string {
	return isAbsolute(path) ? path : resolve(ctx.workdir, path);
}

/**
 * The window a syscall's result belongs in, created on demand.
 *
 * Windows are a consequence of what the agent did, not something it has to ask
 * for: nobody opens an editor, they read a file and there is one.
 */
async function windowFor(
	ws: Workspace,
	app: string,
	_ctx: AppCtx,
	openWindow: (app: string, arg?: string) => Promise<WindowState>,
	/**
	 * Which window, when an app has more than one. The editor has one per file, so
	 * a read either lands in the window already showing that file or opens a new
	 * one — the OS decides, and the agent never names a window to work in.
	 */
	match?: (win: WindowState) => boolean,
	arg?: string,
): Promise<WindowState> {
	if (match) {
		const found = ws.windows.find((win) => win.app === app && match(win));
		if (found) return found;
		return openWindow(app, arg);
	}
	const existing = ws.windows.find((win) => win.app === app);
	if (existing) return existing;
	return await openWindow(app);
}

/**
 * The files window holding the answer to one query, or a new one.
 *
 * The query itself is the identity — not the path, and not the app — because two
 * greps over the same directory are two different questions with two different
 * answers, and the second must not destroy the first.
 */
async function queryWindow(
	ws: Workspace,
	ctx: AppCtx,
	openWindow: (app: string, arg?: string) => Promise<WindowState>,
	query: string,
): Promise<WindowState> {
	return windowFor(ws, "files", ctx, openWindow, (win) => stateString(win, "query") === query, ctx.workdir);
}

export async function runSyscall(
	ws: Workspace,
	name: string,
	args: Record<string, unknown>,
	ctx: AppCtx,
	openWindow: (app: string, arg?: string) => Promise<WindowState>,
): Promise<{ note: string; window: WindowState }> {
	switch (name) {
		case "read": {
			const target = at(ctx, String(args.path));
			const win = await windowFor(ws, "editor", ctx, openWindow, (w) => pathOf(w) === target, target);
			const offset = typeof args.offset === "number" ? args.offset : undefined;
			const limit = typeof args.limit === "number" ? args.limit : undefined;
			const note = showFile(win, target, offset, limit);
			ws.focus(win.id);
			return { note, window: win };
		}
		case "write": {
			const target = at(ctx, String(args.path));
			const win = await windowFor(ws, "editor", ctx, openWindow, (w) => pathOf(w) === target, target);
			const note = writeFile(win, target, String(args.content ?? ""));
			ws.focus(win.id);
			return { note, window: win };
		}
		case "edit": {
			const target = at(ctx, String(args.path));
			const win = await windowFor(ws, "editor", ctx, openWindow, (w) => pathOf(w) === target, target);
			const path = target;
			const replacement = String(args.new ?? "");
			const byLine = typeof args.offset === "number";
			if (byLine && args.old) throw new Error("edit takes either `old` or `offset`/`limit`, not both");
			const note = byLine
				? replaceLines(win, path, args.offset as number, typeof args.limit === "number" ? args.limit : 1, replacement)
				: editFile(win, path, String(args.old ?? ""), replacement, args.all === true);
			ws.focus(win.id);
			return { note, window: win };
		}
		case "ls": {
			// One window per question. Asking the same one again refreshes the window
			// that already holds the answer, so a listing repeated to check on it does
			// not stack up copies; asking a different one leaves the first standing,
			// which a single overwritten window could not do.
			const path = args.path ? at(ctx, String(args.path)) : ctx.workdir;
			const win = await queryWindow(ws, ctx, openWindow, `ls ${path}`);
			const note = showDir(win, path, ctx.workdir);
			ws.focus(win.id);
			return { note, window: win };
		}
		case "grep": {
			const mode = args.mode === "files" || args.mode === "count" ? args.mode : undefined;
			const where = args.path ? at(ctx, String(args.path)) : ctx.workdir;
			const flags = [args.include ? `--include ${args.include}` : "", args.context ? `-C${args.context}` : ""]
				.filter(Boolean)
				.join(" ");
			const win = await queryWindow(
				ws,
				ctx,
				openWindow,
				`grep ${String(args.pattern ?? "")} ${where} ${flags} ${mode ?? "lines"}`,
			);
			const note = grepFiles(
				win,
				String(args.pattern ?? ""),
				args.path ? at(ctx, String(args.path)) : ctx.workdir,
				ctx.workdir,
				{
					...(typeof args.context === "number" ? { context: args.context } : {}),
					...(args.include ? { include: String(args.include) } : {}),
					...(mode ? { mode } : {}),
				},
			);
			ws.focus(win.id);
			return { note, window: win };
		}
		case "glob": {
			const where = args.path ? at(ctx, String(args.path)) : ctx.workdir;
			const win = await queryWindow(ws, ctx, openWindow, `glob ${String(args.pattern ?? "")} ${where}`);
			const note = globFiles(
				win,
				String(args.pattern ?? ""),
				args.path ? at(ctx, String(args.path)) : ctx.workdir,
				ctx.workdir,
			);
			ws.focus(win.id);
			return { note, window: win };
		}
		case "sh": {
			// A window each, and never an existing one: a command's output is written
			// once and then finished with, so the only way it can dirty a screen is by
			// sharing a window with the next command.
			//
			// And a working directory each. There is no session behind these windows
			// carrying a current directory from one to the next — that directory was
			// state the agent could not see, and both failures this design produced
			// came from it. `cd build && make` is one command; `cd build` alone is a
			// command that changes nothing.
			const win = await openWindow("terminal", ctx.workdir);
			const seconds = typeof args.timeout_seconds === "number" ? args.timeout_seconds : undefined;
			const note = await runCommand(win, String(args.command ?? ""), seconds);
			ws.focus(win.id);
			return { note, window: win };
		}
		default:
			throw new Error(`unknown syscall '${name}'`);
	}
}
