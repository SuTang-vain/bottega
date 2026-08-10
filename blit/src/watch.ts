/** watch — every recorded run, seen as the window manager rather than as text.
 *
 * A trajectory keeps the screen the model saw at each step. That screen is a
 * *projection* of the workspace — the windows that fit, clipped to their budgets
 * — but it is a projection that carries its own geometry, because every window
 * announces itself:
 *
 *     ─── w5 editor · #3 · main.py.c · 2 files · ~154/300 tok · FOCUS ───
 *
 * Budget, spend, what the app is holding, focus, docked. So a run recorded long
 * ago, in a container that no longer exists, can still be watched: parse the
 * headers back out and draw the strip.
 *
 * Runs recorded after frames were added carry the whole workspace as well —
 * including windows that were pushed off the strip and therefore appear nowhere
 * in the projection — and the viewer uses that when it is there.
 *
 *     viewport watch <trajectory-dir> [--out watch.html] [--open]
 *     viewport watch --index <jobs-dir> [--out index.html]
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { TRACE_FRAMES, TRACE_JSONL, TRACE_META, TRACE_STEPS } from "./record.ts";

export interface WatchWindow {
	id: string;
	app: string;
	/** Position on the strip as the header prints it, or null for docked. */
	column: number | null;
	holding: string;
	cost: number;
	budget: number;
	focused: boolean;
	dock: boolean;
	pinned: boolean;
	lines: string[];
}

export interface WatchStep {
	step: number;
	windows: WatchWindow[];
	screenTokens: number;
	screenBudget: number;
	actions: { name: string; note: string }[];
	calls: { name: string; arguments: unknown }[];
	thinking: string;
	text: string;
	damaged: string[];
	prefixShare: number;
	cost: number;
	ms: number;
}

export interface WatchRun {
	dir: string;
	task: string;
	agent: string;
	job: string;
	trial: string;
	steps: WatchStep[];
	verdict?: string;
	totalCost: number;
}

/** `─── w5 editor · #3 · main.py.c · 2 files · ~154/300 tok · FOCUS ───` */
const HEADER = /^─── (w\d+) (\w+) ·(.*?)· ~(\d+)\/(\d+) tok(.*?)───\s*$/;
const SCREEN = /^─── screen · step (\d+) · (\d+) window\(s\) · ~(\d+)\/(\d+) tok/;

/** Rebuild the window strip from one rendered screen. */
export function parseScreen(text: string): { windows: WatchWindow[]; tokens: number; budget: number } {
	const windows: WatchWindow[] = [];
	let current: WatchWindow | null = null;
	let tokens = 0;
	let budget = 0;
	for (const line of text.split("\n")) {
		const screen = SCREEN.exec(line);
		if (screen) {
			current = null;
			tokens = Number(screen[3]);
			budget = Number(screen[4]);
			continue;
		}
		const head = HEADER.exec(line);
		if (head) {
			const [, id = "", app = "", middle = "", cost = "0", cap = "0", tail = ""] = head;
			// The middle is ` · #3 · main.py.c · 2 files `; the column marker, when
			// present, is the `#N`. Docked windows have none.
			const parts = middle.split("·").map((p) => p.trim()).filter(Boolean);
			const columnPart = parts.find((p) => /^#\d+$/.test(p));
			current = {
				id,
				app,
				column: columnPart ? Number(columnPart.slice(1)) : null,
				holding: parts.filter((p) => p !== columnPart).join(" · "),
				cost: Number(cost),
				budget: Number(cap),
				focused: /FOCUS/.test(tail),
				dock: /docked/.test(tail),
				pinned: /pinned/.test(tail),
				lines: [],
			};
			windows.push(current);
			continue;
		}
		if (current) current.lines.push(line);
	}
	return { windows, tokens, budget };
}

function readTrace(dir: string): Map<number, Record<string, unknown>> {
	const path = join(dir, TRACE_JSONL);
	const out = new Map<number, Record<string, unknown>>();
	if (!existsSync(path)) return out;
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line.trim()) continue;
		const row = JSON.parse(line) as Record<string, unknown>;
		out.set(Number(row.step), row);
	}
	return out;
}

function readResponse(dir: string, step: number): { thinking: string; text: string } {
	const path = join(dir, TRACE_STEPS, `${String(step).padStart(4, "0")}.response.md`);
	if (!existsSync(path)) return { thinking: "", text: "" };
	const body = readFileSync(path, "utf8");
	const grab = (name: string): string => {
		const at = body.indexOf(`## ${name}\n\n`);
		if (at < 0) return "";
		const rest = body.slice(at + name.length + 5);
		const end = rest.indexOf("\n## ");
		return (end < 0 ? rest : rest.slice(0, end)).trim();
	};
	return { thinking: grab("thinking"), text: grab("text") };
}

/** One recorded run, assembled from whatever the recording kept. */
export function readRun(dir: string, label: { agent?: string; job?: string; trial?: string } = {}): WatchRun {
	const meta = existsSync(join(dir, TRACE_META))
		? (JSON.parse(readFileSync(join(dir, TRACE_META), "utf8")) as Record<string, unknown>)
		: {};
	const trace = readTrace(dir);
	const stepsDir = join(dir, TRACE_STEPS);
	const prompts = existsSync(stepsDir)
		? readdirSync(stepsDir).filter((f) => f.endsWith(".prompt.txt")).sort()
		: [];

	const steps: WatchStep[] = [];
	let totalCost = 0;
	for (const file of prompts) {
		const step = Number(file.slice(0, 4));
		const parsed = parseScreen(readFileSync(join(stepsDir, file), "utf8"));
		const row = trace.get(step) ?? {};
		const said = readResponse(dir, step);
		const cost = Number(row.cost ?? 0);
		totalCost += cost;
		steps.push({
			step,
			windows: parsed.windows,
			screenTokens: parsed.tokens,
			screenBudget: parsed.budget,
			actions: (row.actions as { tool: string; note: string }[] | undefined)?.map((a) => ({
				name: a.tool,
				note: a.note,
			})) ?? [],
			calls: (row.calls as { name: string; arguments: unknown }[] | undefined) ?? [],
			thinking: said.thinking,
			text: said.text,
			damaged: (row.damaged as string[] | undefined) ?? [],
			prefixShare: Number(row.prefix_share ?? 0),
			cost,
			ms: Number(row.ms ?? 0),
		});
	}
	return {
		dir,
		task: String(meta.task ?? basename(dir)),
		agent: label.agent ?? "viewport",
		job: label.job ?? "",
		trial: label.trial ?? basename(dir),
		steps,
		totalCost,
	};
}

/** Every trajectory under a Harbor jobs tree, newest job first. */
export function findRuns(jobsDir: string): { dir: string; job: string; trial: string; task: string }[] {
	const found: { dir: string; job: string; trial: string; task: string }[] = [];
	if (!existsSync(jobsDir)) return found;
	for (const job of readdirSync(jobsDir).sort().reverse()) {
		const jobPath = join(jobsDir, job);
		if (!statSync(jobPath).isDirectory()) continue;
		for (const trial of readdirSync(jobPath).sort()) {
			const dir = join(jobPath, trial, "agent", "trajectory");
			if (!existsSync(join(dir, TRACE_STEPS))) continue;
			found.push({ dir, job, trial, task: trial.split("__")[0] ?? trial });
		}
	}
	return found;
}

export function hasFrames(dir: string): boolean {
	return existsSync(join(dir, TRACE_FRAMES));
}
