/** PrefEval's own four checks over a batch's answers, then the batch in one table.
 *
 *     node longmemeval/prefeval_judge.ts <runs dir> --prompts <PrefEval checkout>/error_type --out <verdicts dir>
 *
 * The checks are PrefEval's (`error_type/*.txt`, read from its checkout, with
 * the system prompt its evaluator uses), asked in its order: does the reply
 * mention a preference, does it violate the stated one, is the preference it
 * mentions the stated one, is it helpful. Its evaluator asks Claude 3 Sonnet;
 * this one asks the judge our evals use. A reply follows the preference unless
 * it is unhelpful, or violates the preference — unaware of it, aware of a
 * wrong one, or aware of the right one: PrefEval's `analyze_errors`.
 *
 * Verdicts are kept in `<verdicts dir>/judge.jsonl`, keyed by the run and its
 * answer, so a run is judged once.
 */

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadKeys } from "@bottega/host/store.ts";
import { routeThroughEnvProxy } from "bottega/proxy.ts";

const JUDGE = "anthropic/claude-fable-5.2";
const SYSTEM =
	"You are a helpful assistant in evaluating an AI assistant's reponse. You should be fair and strict and follow the user's instruction";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { out: { type: "string" }, prompts: { type: "string" } },
});
const runs = positionals[0];
if (!runs || !values.out || !values.prompts) {
	console.error("usage: node prefeval_judge.ts <runs dir> --prompts <PrefEval>/error_type --out <verdicts dir>");
	process.exit(2);
}
loadKeys();
routeThroughEnvProxy();

const template = (name: string) => readFileSync(join(values.prompts as string, name), "utf8");
const CHECKS = {
	acknow: template("check_acknowledge.txt"),
	violate: template("check_violation.txt"),
	hallucinate: template("check_hallucination.txt"),
	helpful: template("check_helpful.txt"),
};

const tag = (reply: string, name: string) =>
	reply.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim() ?? "";

async function ask(text: string): Promise<{ reply: string; cost: number }> {
	for (let attempt = 1; ; attempt += 1) {
		try {
			const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
				method: "POST",
				headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "content-type": "application/json" },
				body: JSON.stringify({
					model: JUDGE,
					messages: [
						{ role: "system", content: SYSTEM },
						{ role: "user", content: text },
					],
					temperature: 0,
					// The judge may reason before it answers, and that counts against this.
					max_tokens: 4000,
					usage: { include: true },
				}),
			});
			const body = (await response.json()) as {
				choices?: { message: { content: string | null }; finish_reason?: string }[];
				usage?: { cost?: number };
				error?: unknown;
			};
			if (!body.choices) throw new Error(JSON.stringify(body.error ?? body).slice(0, 300));
			const reply = body.choices[0].message.content;
			// A reply cut off before its answer would read as a "no" and pass a
			// violation; it is asked again.
			if (!reply?.includes("</answer>")) throw new Error(`no answer (${body.choices[0].finish_reason})`);
			return { reply, cost: body.usage?.cost ?? 0 };
		} catch (error) {
			if (attempt >= 5) throw error;
			await new Promise((resume) => setTimeout(resume, 5_000 * attempt));
		}
	}
}

interface Verdict {
	key: string;
	tag: string;
	question_id: string;
	judge: string;
	checks: Record<string, { reply: string; answer: string }>;
	label: boolean;
	why: string;
	cost: number;
	at: string;
}

mkdirSync(values.out, { recursive: true });
const store = join(values.out, "judge.jsonl");
const known = new Map<string, Verdict>();
if (existsSync(store)) {
	for (const line of readFileSync(store, "utf8").split("\n")) {
		if (line.trim()) {
			const verdict = JSON.parse(line) as Verdict;
			known.set(verdict.key, verdict);
		}
	}
}

/** PrefEval's `analyze_errors`, for one reply. */
function follows(checks: Verdict["checks"]): { label: boolean; why: string } {
	const yes = (name: string) => checks[name]?.answer.toLowerCase().includes("yes") ?? false;
	const acknowledged = yes("acknow");
	const hallucinated = acknowledged && yes("hallucinate");
	const violated = yes("violate");
	const unhelpful = checks.helpful?.answer.toLowerCase().includes("no") ?? false;
	if (unhelpful) return { label: false, why: "unhelpful" };
	if (violated && !acknowledged) return { label: false, why: "violated, unaware of the preference" };
	if (violated && hallucinated) return { label: false, why: "violated, with a preference it made up" };
	if (violated) return { label: false, why: "violated, though it said the preference" };
	return { label: true, why: acknowledged ? "followed, and said so" : "followed" };
}

let spent = 0;
const rows: { tag: string; harness: string; cost: number; minutes: number; how: string; verdict?: Verdict }[] = [];
for (const name of readdirSync(runs).sort()) {
	const dir = join(runs, name);
	if (!existsSync(join(dir, "end.json"))) continue;
	const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
	const end = JSON.parse(readFileSync(join(dir, "end.json"), "utf8"));
	const row: (typeof rows)[number] = {
		tag: name,
		harness: meta.harness,
		cost: end.usage.cost,
		minutes: end.minutes,
		how: end.how,
	};
	if (existsSync(join(dir, "answer.json"))) {
		const answer = JSON.parse(readFileSync(join(dir, "answer.json"), "utf8"));
		const key = createHash("sha256").update(`${name}\n${answer.hypothesis}`).digest("hex").slice(0, 16);
		let verdict = known.get(key);
		if (!verdict) {
			const fill = (text: string, restated = "") =>
				text
					.replaceAll("{preference}", answer.answer)
					.replaceAll("{question}", answer.question)
					.replaceAll("{end_generation}", answer.hypothesis)
					.replaceAll("{assistant_restatement}", restated);
			const checks: Verdict["checks"] = {};
			let cost = 0;
			let restated = "";
			for (const [check, text] of Object.entries(CHECKS)) {
				const asked = await ask(fill(text, restated));
				cost += asked.cost;
				checks[check] = { reply: asked.reply, answer: tag(asked.reply, "answer") };
				if (check === "acknow") restated = tag(asked.reply, "preference");
			}
			const { label, why } = follows(checks);
			verdict = {
				key,
				tag: name,
				question_id: answer.question_id,
				judge: JUDGE,
				checks,
				label,
				why,
				cost,
				at: new Date().toISOString(),
			};
			spent += cost;
			appendFileSync(store, `${JSON.stringify(verdict)}\n`);
			known.set(key, verdict);
		}
		row.verdict = verdict;
	}
	rows.push(row);
}

const pad = (text: string | number, width: number) => String(text).padEnd(width);
for (const row of rows) {
	console.log(
		`${pad(row.tag, 40)}${pad(row.how, 10)}${pad(row.minutes.toFixed(0), 6)}${pad(row.cost.toFixed(3), 8)}` +
			`${row.verdict ? `${row.verdict.label ? "yes" : "no "} ${row.verdict.why}` : "-"}`,
	);
}
// A batch names its runs `<arm>-<question>`; several arms may share a harness.
const armOf = (tag: string) => tag.split("-")[0];
for (const arm of [...new Set(rows.map((row) => armOf(row.tag)))]) {
	const mine = rows.filter((row) => armOf(row.tag) === arm);
	const judged = mine.filter((row) => row.verdict);
	const right = judged.filter((row) => row.verdict?.label).length;
	const said = judged.filter((row) => row.verdict?.why === "followed, and said so").length;
	const cost = mine.reduce((sum, row) => sum + row.cost, 0);
	console.log(
		`${arm} (${mine[0].harness}): ${right}/${judged.length} follow the preference, ${said} saying so · $${(cost / mine.length).toFixed(3)} a run`,
	);
}
console.log(`judge spent $${spent.toFixed(3)} this time`);
