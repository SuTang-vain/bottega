/** LongMemEval's own judge over a batch's answers, then the batch in one table.
 *
 *     node longmemeval/judge.ts <runs dir> --out <verdicts dir>
 *
 * The prompts are the benchmark's (`get_anscheck_prompt` in its
 * `evaluate_qa.py`), word for word, one per question type and one for
 * abstention; the judge is the model it names, GPT-4o 2024-08-06, at
 * temperature 0 and ten tokens, and an answer is right when the judge's reply
 * has "yes" in it. Results stay comparable with the paper's that way.
 *
 * Verdicts are kept in `<verdicts dir>/judge.jsonl`, keyed by the run and its
 * answer, so a verdict is asked for once. The table gives each run's verdict,
 * what it cost and how long it took, and each harness's totals.
 */

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadKeys } from "@bottega/host/store.ts";
import { routeThroughEnvProxy } from "bottega/proxy.ts";

const JUDGE = "openai/gpt-4o-2024-08-06";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
const runs = positionals[0];
if (!runs || !values.out) {
	console.error("usage: node judge.ts <runs dir> --out <verdicts dir>");
	process.exit(2);
}
loadKeys();
routeThroughEnvProxy();

const COMMON =
	"I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no.";

/** `get_anscheck_prompt`, as the benchmark writes it. */
export function prompt(type: string, question: string, answer: string, response: string, abstention: boolean): string {
	if (abstention) {
		return `I will give you an unanswerable question, an explanation, and a response from a model. Please answer yes if the model correctly identifies the question as unanswerable. The model could say that the information is incomplete, or some other information is given but the asked information is not.\n\nQuestion: ${question}\n\nExplanation: ${answer}\n\nModel Response: ${response}\n\nDoes the model correctly identify the question as unanswerable? Answer yes or no only.`;
	}
	if (["single-session-user", "single-session-assistant", "multi-session"].includes(type)) {
		return `${COMMON} \n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
	}
	if (type === "temporal-reasoning") {
		return `${COMMON} In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model's response is still correct. \n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
	}
	if (type === "knowledge-update") {
		return `I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.\n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
	}
	if (type === "single-session-preference") {
		return `I will give you a question, a rubric for desired personalized response, and a response from a model. Please answer yes if the response satisfies the desired response. Otherwise, answer no. The model does not need to reflect all the points in the rubric. The response is correct as long as it recalls and utilizes the user's personal information correctly.\n\nQuestion: ${question}\n\nRubric: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
	}
	throw new Error(`no judge prompt for question type ${type}`);
}

interface Answer {
	question_id: string;
	question_type: string;
	question: string;
	answer: string;
	hypothesis: string;
}

interface Verdict {
	key: string;
	tag: string;
	question_id: string;
	judge: string;
	reply: string;
	label: boolean;
	at: string;
}

async function ask(text: string): Promise<string> {
	for (let attempt = 1; ; attempt += 1) {
		try {
			const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
				method: "POST",
				headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "content-type": "application/json" },
				body: JSON.stringify({
					model: JUDGE,
					messages: [{ role: "user", content: text }],
					temperature: 0,
					max_tokens: 10,
				}),
			});
			const body = (await response.json()) as { choices?: { message: { content: string } }[]; error?: unknown };
			if (!body.choices) throw new Error(JSON.stringify(body.error ?? body).slice(0, 300));
			return body.choices[0].message.content;
		} catch (error) {
			if (attempt >= 5) throw error;
			await new Promise((resume) => setTimeout(resume, 5_000 * attempt));
		}
	}
}

mkdirSync(values.out, { recursive: true });
const store = join(values.out, "judge.jsonl");
const known = new Map<string, Verdict>();
if (existsSync(store)) {
	for (const line of readFileSync(store, "utf8").split("\n")) {
		if (!line.trim()) continue;
		const verdict = JSON.parse(line) as Verdict;
		known.set(verdict.key, verdict);
	}
}

interface Row {
	tag: string;
	harness: string;
	kind: string;
	context: number;
	how: string;
	fed: number;
	of: number;
	minutes: number;
	cost: number;
	label?: boolean;
}

const rows: Row[] = [];
for (const tag of readdirSync(runs).sort()) {
	const dir = join(runs, tag);
	if (!existsSync(join(dir, "meta.json"))) continue;
	const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
	const end = existsSync(join(dir, "end.json")) ? JSON.parse(readFileSync(join(dir, "end.json"), "utf8")) : undefined;
	const progress = existsSync(join(dir, "progress.json"))
		? JSON.parse(readFileSync(join(dir, "progress.json"), "utf8"))
		: undefined;
	const row: Row = {
		tag,
		harness: meta.harness,
		kind: meta.kind,
		context: meta.context,
		how: end?.how ?? "running",
		fed: end?.fed ?? progress?.fed ?? 0,
		of: meta.sessions,
		minutes: end?.minutes ?? progress?.minutes ?? 0,
		cost: end?.usage.cost ?? progress?.usage.cost ?? 0,
	};
	if (existsSync(join(dir, "answer.json"))) {
		const answer = JSON.parse(readFileSync(join(dir, "answer.json"), "utf8")) as Answer;
		const abstention = answer.question_id.includes("_abs");
		const key = createHash("sha256").update(`${tag}\n${answer.hypothesis}`).digest("hex").slice(0, 16);
		let verdict = known.get(key);
		if (!verdict) {
			const reply = await ask(
				prompt(answer.question_type, answer.question, answer.answer, answer.hypothesis, abstention),
			);
			verdict = {
				key,
				tag,
				question_id: answer.question_id,
				judge: JUDGE,
				reply,
				label: reply.toLowerCase().includes("yes"),
				at: new Date().toISOString(),
			};
			appendFileSync(store, `${JSON.stringify(verdict)}\n`);
			known.set(key, verdict);
		}
		row.label = verdict.label;
	}
	rows.push(row);
}

const pad = (text: string | number, width: number) => String(text).padEnd(width);
console.log(
	`${pad("run", 34)}${pad("kind", 30)}${pad("ended", 10)}${pad("fed", 10)}${pad("min", 7)}${pad("$", 8)}right`,
);
for (const row of rows) {
	console.log(
		`${pad(row.tag, 34)}${pad(row.kind, 30)}${pad(row.how, 10)}${pad(`${row.fed}/${row.of}`, 10)}` +
			`${pad(row.minutes.toFixed(0), 7)}${pad(row.cost.toFixed(3), 8)}${row.label === undefined ? "-" : row.label ? "yes" : "no"}`,
	);
}
for (const harness of [...new Set(rows.map((row) => `${row.harness} ${row.context}`))]) {
	const mine = rows.filter((row) => `${row.harness} ${row.context}` === harness);
	const judged = mine.filter((row) => row.label !== undefined);
	const right = judged.filter((row) => row.label).length;
	const cost = mine.reduce((sum, row) => sum + row.cost, 0);
	const minutes = mine.reduce((sum, row) => sum + row.minutes, 0);
	console.log(
		`${harness}: ${right}/${judged.length} right · $${cost.toFixed(3)} · ${minutes.toFixed(0)} min of runs · ` +
			`$${(cost / Math.max(1, mine.length)).toFixed(3)} a question`,
	);
}
