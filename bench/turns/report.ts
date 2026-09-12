/** Tables from one or more results.jsonl of the turn benchmark.
 *
 *     node report.ts .data/<stamp>/results.jsonl [more.jsonl …] [--failures] [--variant v]
 *
 * Pass rate per model × variant, per scenario × variant (over every model),
 * and with `--failures` every failed run with its reason, so a variant's
 * losses can be read one by one.
 */

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { RunResult } from "./run.ts";

const { values, positionals } = parseArgs({
	options: { failures: { type: "boolean", default: false }, variant: { type: "string" }, model: { type: "string" } },
	allowPositionals: true,
});

const loaded: RunResult[] = positionals.flatMap((file) =>
	readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as RunResult),
);
const filtered = loaded.filter(
	(row) => (!values.variant || row.variant === values.variant) && (!values.model || row.model === values.model),
);

// Every table reads the filtered rows, as the failure list does.
const rows = filtered;
const uniq = (list: string[]) => [...new Set(list)];
const variants = uniq(rows.map((row) => row.variant));
const models = uniq(rows.map((row) => row.model));
const scenarios = uniq(rows.map((row) => row.scenario));

/** `strict` is the conjunction; `outcome` what happened; `talk` the judge alone. */
function rate(list: RunResult[], of: (row: RunResult) => boolean = (row) => row.pass): string {
	if (!list.length) return "  –  ";
	const passed = list.filter(of).length;
	return `${String(Math.round((100 * passed) / list.length)).padStart(3)}% (${passed}/${list.length})`;
}

function table(title: string, rowKeys: string[], key: (row: RunResult) => string): void {
	console.log(`\n## ${title}\n`);
	console.log(`| ${"".padEnd(28)} | ${variants.map((v) => v.padEnd(16)).join(" | ")} |`);
	console.log(`| ${"-".repeat(28)} | ${variants.map(() => "-".repeat(16)).join(" | ")} |`);
	for (const rowKey of rowKeys) {
		const cells = variants.map((variant) =>
			rate(rows.filter((row) => key(row) === rowKey && row.variant === variant)).padEnd(16),
		);
		console.log(`| ${rowKey.padEnd(28)} | ${cells.join(" | ")} |`);
	}
	const cells = variants.map((variant) => rate(rows.filter((row) => row.variant === variant)).padEnd(16));
	console.log(`| ${"all".padEnd(28)} | ${cells.join(" | ")} |`);
}

table("strict pass rate by model", models, (row) => row.model);
table("strict pass rate by scenario (all models)", scenarios, (row) => row.scenario);

console.log("\n## the three scores, by variant\n");
console.log("| variant | strict | outcome (first ∧ ended ∧ check) | talk (judge) | judged by the fallback |");
console.log("| --- | --- | --- | --- | --- |");
for (const variant of variants) {
	const list = rows.filter((row) => row.variant === variant);
	const judged = list.filter((row) => row.judge);
	const fallback = judged.filter((row) => row.judge?.by === "openai/gpt-6-astra").length;
	console.log(
		`| ${variant} | ${rate(list)} | ${rate(list, (row) => row.outcomePass)} | ${rate(judged, (row) => row.judge?.pass === true)} | ${fallback}/${judged.length} |`,
	);
}

console.log("\n## cost, steps, and two failures the pass rate hides\n");
console.log(
	"| variant | runs | $ total | steps/run | posts/run | looks before answering | answered as dropped prose | ended idle | ended cap | errors |",
);
console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const variant of variants) {
	const list = rows.filter((row) => row.variant === variant);
	const n = list.length || 1;
	const cost = list.reduce((sum, row) => sum + row.cost + (row.judgeCost ?? 0), 0);
	const steps = list.reduce((sum, row) => sum + row.steps.length, 0) / n;
	const posts = list.reduce((sum, row) => sum + row.posts.length, 0) / n;
	const idle = list.filter((row) => row.ended === "idle" || row.ended === "wait").length;
	const cap = list.filter((row) => row.ended === "cap").length;
	const errors = list.filter((row) => row.ended.startsWith("error")).length;
	// Economy: looks (ls/read/grep/glob/sh) taken before the first message, per run.
	const LOOK = new Set(["ls", "read", "grep", "glob", "sh"]);
	let looks = 0;
	for (const row of list) {
		for (const entry of row.steps) {
			const names = entry.calls.map((c) => c.name);
			looks += names.filter((name) => LOOK.has(name)).length;
			if (names.includes("chat_post")) break;
		}
	}
	// The failure this harness must catch first: an answer written as text outside
	// any tool call, which the world drops — the run ends with a message nobody saw.
	const prose = list.filter((row) => {
		const last = row.steps[row.steps.length - 1];
		return last && !last.calls.length && last.text.trim() && !row.posts.length;
	}).length;
	console.log(
		`| ${variant} | ${list.length} | ${cost.toFixed(3)} | ${steps.toFixed(2)} | ${posts.toFixed(2)} | ${(looks / n).toFixed(2)} | ${prose} | ${idle} | ${cap} | ${errors} |`,
	);
}

if (values.failures) {
	console.log("\n## failures\n");
	for (const row of filtered.filter((entry) => !entry.pass)) {
		const why = !row.first.pass
			? `first: ${row.first.why}`
			: row.judge && !row.judge.pass
				? `judge: ${row.judge.why}`
				: `${row.posts.length} post(s), ended ${row.ended}`;
		const trail = row.steps.map((entry) => entry.calls.map((c) => c.name).join("+") || "∅").join(" → ");
		console.log(`- ${row.variant} · ${row.model} · ${row.scenario}#${row.sample}: ${why}\n    ${trail}`);
		for (const post of row.posts) console.log(`    › ${post.replace(/\s+/g, " ").slice(0, 160)}`);
	}
}
