/** notes — the agent's own memory.
 *
 * With no message history, nothing the agent thought in an earlier step survives
 * unless it wrote it somewhere. This window is that somewhere: a scratchpad that
 * lives on the strip like any other window, costs tokens only while it is on
 * screen, and can be scrolled back into view when the agent needs to remember.
 *
 * Backed by a real file under the workspace so a human can read it too.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { replaceBuffer, type WindowState } from "../workspace.ts";
import { splitVerb, stateString, type AppCtx, type AppDef } from "./index.ts";

function reload(win: WindowState): void {
	const path = stateString(win, "path");
	const text = existsSync(path) ? readFileSync(path, "utf8") : "";
	replaceBuffer(win, text.trimEnd() || "[empty — `append <text>` to write something down]");
}

function write(win: WindowState, text: string): void {
	const path = stateString(win, "path");
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text.endsWith("\n") || !text ? text : `${text}\n`);
	reload(win);
}

function current(win: WindowState): string {
	const path = stateString(win, "path");
	return existsSync(path) ? readFileSync(path, "utf8") : "";
}

export const notes: AppDef = {
	name: "notes",
	summary: "a persistent scratchpad — your only memory across steps; write down anything you must not forget",
	verbs: [
		"append <text> — add text (may be multi-line) to the end",
		"set <text> — replace the whole note",
		"clear — empty the note",
	],
	defaults: { budget: 350, anchor: "top" },

	open(arg, win, ctx) {
		const name = arg?.trim() || "notes.md";
		win.state.path = isAbsolute(name) ? name : resolve(ctx.workdir, name);
		win.title = name;
		reload(win);
	},

	input(text, win) {
		const { verb, rest } = splitVerb(text);
		if (verb === "append") {
			const before = current(win);
			write(win, before ? `${before.trimEnd()}\n${rest}` : rest);
			return `appended ${rest.split("\n").length} line(s) to notes`;
		}
		if (verb === "set") {
			write(win, rest);
			return "replaced notes";
		}
		if (verb === "clear") {
			write(win, "");
			return "cleared notes";
		}
		throw new Error(`notes: unknown verb '${verb}'`);
	},

	status(win) {
		return `${win.lines.length} lines`;
	},
};
