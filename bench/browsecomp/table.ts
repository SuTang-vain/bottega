/** A BrowseComp-Plus batch in one table: each runtime at each context, and the questions both answered.
 *
 *     node browsecomp/table.ts <runs dir> [--verdicts <dir with judge.jsonl>] [--runs]
 *
 * Per runtime × context: how many runs ended and how, how many were judged
 * right, and per run the mean model calls, cost, minutes and largest prompt
 * (the most tokens one call was sent, read cache included), and the largest of
 * those. "No answer" counts runs that posted nothing with an exact answer in
 * it. Then, per context, the questions both runtimes were judged on: right on
 * both, on one only, on neither. `--runs` lists every run first; a run still
 * going shows its heartbeat's age.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

export interface Verdict {
	key: string;
	tag: string;
	id: string;
	judge: string;
	reply: string;
	extracted: string;
	correct: boolean;
	confidence: number | null;
	cost: number;
	at: string;
	/** What was graded, when it was not the whole post. */
	graded?: string;
}

export interface Row {
	tag: string;
	harness: string;
	question: string;
	context: number;
	how: string;
	steps: number;
	minutes: number;
	cost: number;
	maxPrompt: number;
	compactions: number;
	answered: boolean;
	beat?: number;
	verdict?: Verdict;
}

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

/** What a verdict is for: one run's answer as it stands, so a run made again is judged again. */
export const verdictKey = (tag: string, hypothesis: string): string =>
	createHash("sha256").update(`${tag}\n${hypothesis}`).digest("hex").slice(0, 16);

/** Every verdict in `<dir>/judge.jsonl`, by its key. */
export function loadVerdicts(dir: string | undefined): Map<string, Verdict> {
	const byKey = new Map<string, Verdict>();
	const file = dir ? join(dir, "judge.jsonl") : "";
	if (!file || !existsSync(file)) return byKey;
	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		const verdict = JSON.parse(line) as Verdict;
		byKey.set(verdict.key, verdict);
	}
	return byKey;
}

export function rowsOf(runs: string, verdicts: Map<string, Verdict>): Row[] {
	const rows: Row[] = [];
	for (const tag of readdirSync(runs).sort()) {
		const dir = join(runs, tag);
		if (!existsSync(join(dir, "meta.json"))) continue;
		const meta = read(join(dir, "meta.json"));
		const end = existsSync(join(dir, "end.json")) ? read(join(dir, "end.json")) : undefined;
		const progress = existsSync(join(dir, "progress.json")) ? read(join(dir, "progress.json")) : undefined;
		const answer = existsSync(join(dir, "answer.json")) ? read(join(dir, "answer.json")) : undefined;
		const key = answer ? verdictKey(tag, answer.hypothesis) : undefined;
		rows.push({
			tag,
			harness: meta.harness,
			question: meta.question,
			context: meta.context,
			how: end?.how ?? "running",
			steps: end?.steps ?? progress?.steps ?? 0,
			minutes: end?.minutes ?? progress?.minutes ?? 0,
			cost: end?.usage.cost ?? progress?.usage.cost ?? 0,
			maxPrompt: end?.maxPrompt ?? progress?.maxPrompt ?? 0,
			compactions: existsSync(join(dir, "compactions.jsonl"))
				? readFileSync(join(dir, "compactions.jsonl"), "utf8").split("\n").filter(Boolean).length
				: 0,
			answered: /exact answer\s*:/i.test(answer?.hypothesis ?? ""),
			...(end || !progress ? {} : { beat: (Date.now() - statSync(join(dir, "progress.json")).mtimeMs) / 1000 }),
			...(key && verdicts.get(key) ? { verdict: verdicts.get(key) } : {}),
		});
	}
	return rows;
}

const pad = (text: string | number, width: number) => String(text).padEnd(width);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const k = (tokens: number) => `${(tokens / 1000).toFixed(1)}k`;

export function printTable(rows: Row[], listRuns = false): void {
	if (listRuns) {
		console.log(
			`${pad("run", 30)}${pad("ended", 12)}${pad("steps", 7)}${pad("min", 6)}${pad("$", 8)}${pad("largest", 9)}${pad("compact", 9)}right`,
		);
		for (const row of rows) {
			// A run still going shows how long ago its heartbeat was, in seconds.
			const how = row.how === "running" ? `beat ${(row.beat ?? 0).toFixed(0)}s` : (row.how.split(":")[0] ?? "");
			console.log(
				`${pad(row.tag, 30)}${pad(how.slice(0, 11), 12)}${pad(row.steps, 7)}${pad(row.minutes.toFixed(0), 6)}` +
					`${pad(row.cost.toFixed(3), 8)}${pad(k(row.maxPrompt), 9)}${pad(row.harness === "pi" ? row.compactions : "-", 9)}` +
					`${row.verdict ? (row.verdict.correct ? "yes" : "no") : row.how === "running" || row.answered ? "-" : "no answer"}`,
			);
		}
		console.log();
	}
	console.log(
		`${pad("arm", 16)}${pad("ended", 7)}${pad("right", 13)}${pad("no answer", 11)}${pad("steps", 8)}${pad("$/run", 8)}` +
			`${pad("min/run", 9)}${pad("largest", 9)}${pad("max", 9)}endings`,
	);
	const arms = [...new Set(rows.map((row) => `${row.harness} ${row.context}`))].sort();
	for (const arm of arms) {
		const mine = rows.filter((row) => `${row.harness} ${row.context}` === arm);
		const ended = mine.filter((row) => row.how !== "running");
		const judged = ended.filter((row) => row.verdict);
		const right = judged.filter((row) => row.verdict?.correct).length;
		const endings = new Map<string, number>();
		for (const row of ended) {
			const how = row.how.split(":")[0] ?? row.how;
			endings.set(how, (endings.get(how) ?? 0) + 1);
		}
		const running = mine.length - ended.length;
		console.log(
			`${pad(arm, 16)}${pad(ended.length, 7)}` +
				`${pad(judged.length ? `${right}/${judged.length} ${((100 * right) / judged.length).toFixed(1)}%` : "-", 13)}` +
				`${pad(ended.filter((row) => !row.answered).length, 11)}${pad(mean(ended.map((r) => r.steps)).toFixed(1), 8)}` +
				`${pad(mean(ended.map((r) => r.cost)).toFixed(3), 8)}${pad(mean(ended.map((r) => r.minutes)).toFixed(1), 9)}` +
				`${pad(k(mean(ended.map((r) => r.maxPrompt))), 9)}${pad(k(Math.max(0, ...ended.map((r) => r.maxPrompt))), 9)}` +
				[...[...endings].map(([how, n]) => `${how} ${n}`), ...(running ? [`${running} running`] : [])].join(", "),
		);
	}
	for (const context of [...new Set(rows.map((row) => row.context))].sort((a, b) => a - b)) {
		const at = rows.filter((row) => row.context === context && row.verdict);
		const by = (harness: string) => new Map(at.filter((r) => r.harness === harness).map((r) => [r.question, r]));
		const bottega = by("bottega");
		const pi = by("pi");
		const both = [...bottega.keys()].filter((q) => pi.has(q));
		if (!both.length) continue;
		const right = (row: Row | undefined) => Boolean(row?.verdict?.correct);
		const count = (test: (q: string) => boolean) => both.filter(test).length;
		console.log(
			`context ${context}, ${both.length} questions judged on both: both right ${count((q) => right(bottega.get(q)) && right(pi.get(q)))}, ` +
				`bottega only ${count((q) => right(bottega.get(q)) && !right(pi.get(q)))}, ` +
				`pi only ${count((q) => !right(bottega.get(q)) && right(pi.get(q)))}, ` +
				`neither ${count((q) => !right(bottega.get(q)) && !right(pi.get(q)))}`,
		);
	}
}

if (import.meta.main) {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: { verdicts: { type: "string" }, runs: { type: "boolean", default: false } },
	});
	const runs = positionals[0];
	if (!runs) {
		console.error("usage: node table.ts <runs dir> [--verdicts <dir>] [--runs]");
		process.exit(2);
	}
	printTable(rowsOf(runs, loadVerdicts(values.verdicts)), values.runs);
}
