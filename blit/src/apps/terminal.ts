/** terminal — one command, one window.
 *
 * `sh` runs a command and the output lands here rather than coming back as a
 * tool result. That difference is the whole design in one app: a transcript has
 * to keep every command's output forever, because it has nowhere else to put
 * it, while a window can be bounded, scrolled back through, and stood down when
 * the screen needs the room.
 *
 * There is one window per command, not one window per shell. The scrollback used
 * to be a single window that appended, folded its own old commands to a line, and
 * decided for itself which of them to keep whole — a window manager inside a
 * window, doing badly what the one outside it does well. Worse, it changed as one
 * block on every step while being 55% of a typical screen, so a single appended
 * command dirtied everything in it: false sharing, in the cache-line sense.
 *
 * Nothing retires a command window but the agent. An earlier version dropped the
 * fortieth-oldest, and that was the same overreach as the app folding its own
 * scrollback: a window manager knows how long ago something changed, which is
 * enough to decide what to shrink, and nothing at all about whether the agent is
 * done with it. `close terminal` puts the whole lot down in one call.
 *
 * Cut into one window per command it costs a title bar each and buys two things
 * the app could not do for itself. Only the new command's window is dirty, so the
 * paint order can sort the rest to the front and keep them byte-identical; and
 * standing down under pressure becomes the same collapse every other window gets,
 * with the same rule about staying down.
 *
 * Measured over 1209 recorded turns, splitting alone would have moved the median
 * reusable prefix 13.4% → 16.6%, and reordering alone 13.4% → 15.8%; together
 * they move it to 54.8%. Neither half is worth anything without the other, which
 * is why an earlier permutation-only test of this idea measured no gain and was
 * wrong to conclude there was none.
 *
 * The shell was removed from an earlier version as an experimental control —
 * with one available, a capable model would `cat` and patch its way around the
 * window system without ever opening an editor. That control was protecting a
 * mistaken premise. There is nothing to route around: using the shell *is*
 * using a window, and its state is managed exactly like any other.
 */

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { push, type WindowState, type Workspace } from "../workspace.ts";
import { stateNumber, stateString, type AppDef } from "./index.ts";

const PWD_MARKER = "__viewport_pwd__";
const DEFAULT_TIMEOUT = 120;

/** How much of a command fits in a title bar. */
const TITLE_WIDTH = 60;

function tilde(path: string): string {
	const home = process.env.HOME;
	return home && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

function runBash(command: string, cwd: string, seconds: number): Promise<{ output: string; cwd: string; code: number }> {
	// The marker survives a failing command, so `cd` still takes effect.
	const script = `${command}\n__viewport_status=$?\nprintf '\\n%s%s\\n' '${PWD_MARKER}' "$PWD"\nexit $__viewport_status`;
	return new Promise((done) => {
		// Its own process group, so a command that starts a server can be killed
		// along with what it started. Killing only bash leaves the child holding
		// this pipe open, and then `close` never fires.
		const child = spawn("bash", ["-c", script], { cwd, detached: true });
		const chunks: Buffer[] = [];
		let timedOut = false;
		let settled = false;

		const finish = (code: number) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			const raw = Buffer.concat(chunks).toString();
			let output = raw;
			let nextCwd = cwd;
			// The marker only counts at the start of a line. `set -x` traces the
			// `printf` this appends, and that trace *contains* the marker mid-line —
			// so searching the whole text found the trace instead of the output it
			// was describing, and the working directory became `/app\n+ exit 0`.
			// Every command after that one failed, for the rest of the run.
			const lines = raw.split("\n");
			const at = lines.findLastIndex((line) => line.startsWith(PWD_MARKER));
			if (at >= 0) {
				nextCwd = (lines[at] as string).slice(PWD_MARKER.length).trim() || cwd;
				output = lines.slice(0, at).join("\n");
			}
			if (timedOut) output += `\n[killed after ${seconds}s]`;
			done({ output: output.replace(/\n+$/, ""), cwd: nextCwd, code });
		};

		const timer = setTimeout(() => {
			timedOut = true;
			try {
				// Negative pid: the whole group, not just bash.
				if (child.pid) process.kill(-child.pid, "SIGKILL");
			} catch {
				// Already gone, or no permission to signal the group — either way
				// the timeout still has to end this call.
			}
			// Resolve now rather than waiting for `close`. A surviving grandchild
			// that inherited stdout keeps the stream open indefinitely, and a step
			// that never returns costs the entire run: one blocking command burned
			// 28 minutes of a 30-minute budget before this was fixed.
			finish(124);
		}, seconds * 1000);

		child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			done({ output: `viewport: failed to start bash: ${error.message}`, cwd, code: 127 });
		});
		child.on("close", (code) => finish(code ?? 0));
	});
}

/**
 * Where the next command runs: wherever the last one finished, if that is still
 * a directory.
 *
 * A `cd` into a directory the agent later deletes used to leave the shell
 * unusable — and unrecoverable, because the check ran when the window opened,
 * before the command that would have escaped it could run. Measured on
 * configure-git-webserver: four steps spent failing, and it only recovered
 * because the agent thought to close the windows holding the stale path.
 */
export function shellCwd(ws: Workspace, fallback: string): string {
	const wanted = ws.data.shellCwd;
	if (wanted && existsSync(wanted) && statSync(wanted).isDirectory()) return wanted;
	return fallback;
}

/** Run a command in its own window. */
export async function runCommand(win: WindowState, command: string, seconds = DEFAULT_TIMEOUT): Promise<string> {
	const cwd = stateString(win, "cwd", process.cwd());
	win.state.command = command;
	win.title = `$ ${command.split("\n")[0]?.slice(0, TITLE_WIDTH) ?? ""}`;
	const result = await runBash(command, cwd, seconds);
	// The title bar carries the command, so the output does not repeat it — except
	// when the bar had to cut it short, and then the whole of it leads the output
	// rather than leaving the screen showing half a pipeline.
	if (command.length > TITLE_WIDTH || command.includes("\n")) push(win, `$ ${command}`);
	if (result.output) push(win, result.output);

	win.state.cwd = result.cwd;
	win.state.code = result.code;
	win.scroll = 0;
	const lines = result.output ? result.output.split("\n").length : 0;
	return `exit ${result.code}, ${lines} line(s) of output`;
}

export const terminal: AppDef = {
	name: "terminal",
	summary: "command output; `sh` runs here and each command gets a window of its own",
	// Not `volatile`. That flag exists for a window that changes by its nature
	// rather than by circumstance, and a command's window is written once and then
	// never again — which is the point of there being one per command.
	defaults: { budget: 600, anchor: "bottom", minContent: 300 },

	collapsed(win) {
		const command = stateString(win, "command");
		if (!command) return "(no command yet)";
		const lines = win.lines.length;
		return (
			`$ ${command.split("\n")[0]?.slice(0, TITLE_WIDTH) ?? ""} → exit ${stateNumber(win, "code")}, ` +
			`${lines} line(s) — no room to show it; \`focus ${win.id}\` to bring it back`
		);
	},

	open(arg, win, ctx) {
		// An explicit directory is checked, because the agent named it and a typo
		// should be said out loud. An inherited one is not: `shellCwd` has already
		// fallen back if it went stale, and refusing to open the window would
		// refuse the command that was about to fix it.
		const cwd = arg?.trim() || ctx.workdir;
		if (arg?.trim() && (!existsSync(cwd) || !statSync(cwd).isDirectory())) throw new Error(`not a directory: ${cwd}`);
		win.state.cwd = cwd;
		// Where the shell started, so a title bar can say where a command ran only
		// when that is somewhere else. Repeated on every window it is a long string
		// carrying no information.
		win.state.home = ctx.workdir;
		win.title = tilde(cwd);
	},

	/**
	 * Fixed the moment the command finishes, and never touched again — which is
	 * what makes it free. The count of commands used to live in a title bar here
	 * and moved on every one of them, in front of a scrollback that had not
	 * changed at all, costing the whole window its cache entry.
	 */
	status(win) {
		const cwd = stateString(win, "cwd");
		if (win.state.command === undefined) return tilde(cwd);
		const elsewhere = cwd && cwd !== stateString(win, "home", cwd) ? ` · ${tilde(cwd)}` : "";
		return `exit ${stateNumber(win, "code")}${elsewhere}`;
	},
};
