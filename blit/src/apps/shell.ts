/** shell — a terminal window.
 *
 * Whatever the agent types is a bash command; there are no verbs. The window
 * keeps its own cwd across commands (tracked by echoing $PWD after each one),
 * so it behaves like a terminal a human left open, not like a stateless tool
 * call. Output lands in the scrollback: recent lines are on screen, older ones
 * are still there if the agent scrolls back, and none of it costs tokens once
 * it has scrolled out.
 */

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { push, type WindowState } from "../workspace.ts";
import { stateString, type AppCtx, type AppDef } from "./index.ts";

const PWD_MARKER = "__viewport_pwd__";
const TIMEOUT_SECONDS = 120;

function runBash(command: string, cwd: string): Promise<{ output: string; cwd: string; code: number }> {
	// The trailing marker survives a failing command, so `cd` still takes effect.
	const script = `${command}\n__viewport_status=$?\nprintf '\\n%s%s\\n' '${PWD_MARKER}' "$PWD"\nexit $__viewport_status`;
	return new Promise((done) => {
		const child = spawn("bash", ["-c", script], { cwd });
		const chunks: Buffer[] = [];
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, TIMEOUT_SECONDS * 1000);
		child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
		child.on("error", (error) => {
			clearTimeout(timer);
			done({ output: `viewport: failed to start bash: ${error.message}`, cwd, code: 127 });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			const raw = Buffer.concat(chunks).toString();
			let output = raw;
			let nextCwd = cwd;
			const at = raw.lastIndexOf(PWD_MARKER);
			if (at >= 0) {
				nextCwd = raw.slice(at + PWD_MARKER.length).trim() || cwd;
				output = raw.slice(0, at);
			}
			if (timedOut) output += `\n[killed after ${TIMEOUT_SECONDS}s]`;
			done({ output: output.replace(/\n+$/, ""), cwd: nextCwd, code: code ?? 0 });
		});
	});
}

/** Shorten $HOME to `~` — prompts and title bars are read far more than they are parsed. */
function tilde(path: string): string {
	const home = process.env.HOME;
	return home && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

/** bash expands `~` itself; the window's own path argument has to be expanded here. */
function expandHome(path: string): string {
	const home = process.env.HOME;
	if (!home) return path;
	if (path === "~") return home;
	return path.startsWith("~/") ? `${home}${path.slice(1)}` : path;
}

export const shell: AppDef = {
	name: "shell",
	summary: "a bash terminal with its own cwd and scrollback; anything you type is run as a command",
	verbs: ["<any bash command> — runs in this window's cwd; `cd` persists"],
	defaults: { budget: 500, anchor: "bottom" },

	open(arg, win, ctx) {
		let cwd = arg ? resolve(ctx.workdir, expandHome(arg.trim())) : ctx.workdir;
		if (!existsSync(cwd)) throw new Error(`no such directory: ${cwd}`);
		// A shell opened on a file is a near-miss, not an error: use its directory,
		// and say so, rather than spawning bash with a cwd that cannot exist.
		if (!statSync(cwd).isDirectory()) {
			const parent = dirname(cwd);
			push(win, `[${cwd} is a file — starting in ${tilde(parent)} instead]`);
			cwd = parent;
		}
		win.state.cwd = cwd;
		win.title = tilde(cwd);
		push(win, `[shell in ${tilde(cwd)}]`);
	},

	async input(text, win) {
		const command = text.trim();
		if (!command) return "empty command, ignored";
		const cwd = stateString(win, "cwd", process.cwd());
		push(win, `$ ${command}`);
		const result = await runBash(command, cwd);
		if (result.output) push(win, result.output);
		if (result.code !== 0) push(win, `[exit ${result.code}]`);
		win.state.cwd = result.cwd;
		win.title = tilde(result.cwd);
		win.scroll = 0; // follow the tail
		return `ran \`${command.split("\n")[0]}\` (exit ${result.code})`;
	},

	status(win: WindowState) {
		return tilde(stateString(win, "cwd"));
	},
};
