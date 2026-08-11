/** terminal — command output, rendered.
 *
 * `sh` runs a command and the output lands here rather than coming back as a
 * tool result. That difference is the whole design in one app: a transcript has
 * to keep every command's output forever, because it has nowhere else to put
 * it, while a window can be bounded, scrolled back through, and superseded by
 * the next command.
 *
 * The shell was removed from an earlier version as an experimental control —
 * with one available, a capable model would `cat` and patch its way around the
 * window system without ever opening an editor. That control was protecting a
 * mistaken premise. There is nothing to route around: using the shell *is*
 * using a window, and its state is managed exactly like any other.
 */

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { lineCost } from "../render.ts";
import { push, type WindowState } from "../workspace.ts";
import { stateString, type AppDef } from "./index.ts";

const PWD_MARKER = "__viewport_pwd__";
const DEFAULT_TIMEOUT = 120;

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
			const at = raw.lastIndexOf(PWD_MARKER);
			if (at >= 0) {
				nextCwd = raw.slice(at + PWD_MARKER.length).trim() || cwd;
				output = raw.slice(0, at);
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

interface Run {
	/** `c3` — what `close` names when the agent is done with this output. */
	id: string;
	/**
	 * Set once this command's output has been shown as a one-line summary, and
	 * never cleared. See `body`: unfolding rewrites text the model has already
	 * been given, which costs every cached token behind it.
	 */
	folded?: boolean;
	command: string;
	output: string[];
	code: number;
}

function runs(win: WindowState): Run[] {
	const value = win.state.runs;
	if (!Array.isArray(value)) {
		win.state.runs = [];
		return win.state.runs as Run[];
	}
	// Tolerate a workspace saved before runs were addressable.
	(value as Run[]).forEach((run, i) => {
		if (!run.id) run.id = `c${i + 1}`;
	});
	return value as Run[];
}

/** Keep this many commands' text; older ones survive only as their summary line. */
const KEEP_RUNS = 40;

/** Run a command in this terminal, appending to its scrollback. */
export async function runCommand(win: WindowState, command: string, seconds = DEFAULT_TIMEOUT): Promise<string> {
	const cwd = stateString(win, "cwd", process.cwd());
	push(win, `$ ${command}`);
	const result = await runBash(command, cwd, seconds);
	if (result.output) push(win, result.output);
	if (result.code !== 0) push(win, `[exit ${result.code}]`);

	// Kept as commands, not just as text. A terminal that only knows its bytes can
	// offer the model the last N of them; one that knows where each command began
	// can show the recent ones whole and fold the rest to a line — which is how a
	// person reads a terminal, scanning the commands and opening the one that
	// matters. This is the editor's regions applied to the other big window.
	const list = runs(win);
	const n = typeof win.state.nextRun === "number" ? win.state.nextRun : list.length + 1;
	win.state.nextRun = n + 1;
	list.push({ id: `c${n}`, command, output: result.output ? result.output.split("\n") : [], code: result.code });
	if (list.length > KEEP_RUNS) list.splice(0, list.length - KEEP_RUNS);

	win.state.cwd = result.cwd;
	win.title = tilde(result.cwd);
	win.scroll = 0;
	const lines = result.output ? result.output.split("\n").length : 0;
	return `exit ${result.code}, ${lines} line(s) of output`;
}

export const terminal: AppDef = {
	name: "terminal",
	summary: "command output; `sh` runs here and the scrollback stays until it falls out of the window",
	// Below ~200 tokens a terminal shows one short command and nothing before it,
	// which is worse than saying plainly how much history is waiting.
	defaults: { budget: 600, anchor: "bottom", volatile: true, minContent: 400 },

	collapsed(win) {
		const list = runs(win);
		const last = list[list.length - 1];
		return list.length
			? `${list.length} command(s), newest \`${(last?.command ?? "").split("\n")[0]?.slice(0, 60) ?? ""}\` — ` +
				`no room to show them; \`close\` something or re-run what you need`
			: "(no commands yet)";
	},

	/**
	 * Drop one command's output. Same shape as closing a file in the editor: the
	 * window holds several things, and the newest one being a thousand lines of
	 * build log should not cost the agent everything it ran before it.
	 */
	close(target, win) {
		const list = runs(win);
		const at = list.findIndex((run) => run.id === target);
		if (at < 0) return undefined;
		const [gone] = list.splice(at, 1);
		return `closed ${target} ($ ${gone?.command ?? ""}); ${list.length} command(s) still in the scrollback`;
	},

	open(arg, win, ctx) {
		const cwd = arg?.trim() || ctx.workdir;
		if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`not a directory: ${cwd}`);
		win.state.cwd = cwd;
		win.title = tilde(cwd);
		push(win, `[terminal in ${tilde(cwd)}]`);
	},

	status(win) {
		// Nothing, once anything has run. The count used to live here, and it moved
		// with every command — in front of a scrollback that had not changed at all,
		// which cost the whole window its cache. The body already ends in `cN`, so
		// the number is on screen anyway, in a place that only grows.
		return runs(win).length ? "" : tilde(stateString(win, "cwd"));
	},

	/**
	 * The recent commands in full, the older ones as one line each — and once a
	 * command has folded it stays folded, so this window only ever grows at the end.
	 *
	 * A byte-tail spends its budget on whatever happened to be last, which after a
	 * build is a thousand lines of compiler chatter and after a `ls` is nothing.
	 * Spending it per *command* keeps what the agent is working on whole and still
	 * says what came before — `$ pytest -q → exit 1, 340 lines` is enough to
	 * remember having run it, and enough to decide to scroll back for it.
	 *
	 * The folding is *sticky*, and that is a cache decision rather than a display
	 * one. Deciding afresh every turn meant a new command could push an older one
	 * from full text to a summary, which rewrites a line the model had already been
	 * shown — and since KV cache reuse is prefix-only on every API we can reach,
	 * rewriting anything early throws away everything after it. Measured over 1209
	 * turns, the reusable prefix ended inside this window 74% of the time, and this
	 * window is 55% of a typical screen. Attention has locality — the same window
	 * is the hot one on 94% of consecutive steps — so the *screen's* order already
	 * keeps the quiet windows in front. This applies the same idea one level down:
	 * inside the hot window, keep everything the model has seen byte-identical and
	 * add only at the end.
	 *
	 * The price is that a command which folded under pressure does not unfold when
	 * room appears later. That is the right trade at these prices: a cache write
	 * costs 12.5× a cache read, so re-earning a screen is far more expensive than
	 * showing one command in less detail.
	 */
	body(win) {
		const list = runs(win);
		// Once anything has run, the run list is the terminal — falling back to the
		// raw buffer here would put back the output the agent just closed.
		if (!list.length) return typeof win.state.nextRun === "number" ? ["[scrollback cleared]"] : win.lines.slice(-40);

		const budget = Math.max(60, win.budget - 8);
		const rendered: string[][] = [];
		let spent = 0;
		// Newest first while deciding what fits; printed oldest first, because that
		// is the order things happened in and the order the model reads.
		for (let i = list.length - 1; i >= 0; i -= 1) {
			const run = list[i] as Run;
			const head = `${run.id} $ ${run.command}`;
			const tail = run.code === 0 ? "" : `[exit ${run.code}]`;
			const full = [head, ...run.output, ...(tail ? [tail] : [])];
			const fullCost = full.reduce((sum, line) => sum + lineCost(line), 0);
			const summary = `${head}  → exit ${run.code}, ${run.output.length} line(s)`;
			if (!run.folded && spent + fullCost <= budget) {
				rendered.unshift(full);
				spent += fullCost;
			} else {
				// Folded now, and folded from here on: the model has been shown this
				// line, and showing it a second way costs the whole screen behind it.
				run.folded = true;
				rendered.unshift([summary]);
				spent += lineCost(summary);
			}
		}
		return rendered.flatMap((block, i) => (i ? ["", ...block] : block));
	},
};
