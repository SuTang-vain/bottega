/** BrowseComp's grader over a batch's answers, then the batch in one table (`table.ts`).
 *
 *     node browsecomp/judge.ts <runs dir> --gold <data>/gold/answers.jsonl --out <verdicts dir> [--parallel 4]
 *
 * The prompt is BrowseComp's `GRADER_TEMPLATE` (simple-evals'
 * `browsecomp_eval.py`, which BrowseComp-Plus's prompts repeat), word for
 * word: the judge extracts the final exact answer from the response and says
 * whether it matches the correct answer. The judge is Fable 5.2, our evals'
 * judge, through OpenRouter. It reasons before it answers, so its allowance is
 * large, and a reply without a `correct:` verdict is asked again.
 *
 * The gold answers are read here, on this machine; no box ever holds them.
 * Verdicts are kept in `<verdicts dir>/judge.jsonl`, keyed by the run and its
 * answer (`verdictKey`), so a verdict is asked for once and a batch can be
 * judged again as more of it ends.
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadKeys } from "@bottega/host/store.ts";
import { routeThroughEnvProxy } from "bottega/proxy.ts";
import { loadVerdicts, printTable, rowsOf, type Verdict, verdictKey } from "./table.ts";

const JUDGE = "anthropic/claude-fable-5.2";

/** `GRADER_TEMPLATE`, from simple-evals' `browsecomp_eval.py`. */
const GRADER_TEMPLATE = `
Judge whether the following [response] to [question] is correct or not based on the precise and unambiguous [correct_answer] below.

[question]: {question}

[response]: {response}

Your judgement must be in the format and criteria specified below:

extracted_final_answer: The final exact answer extracted from the [response]. Put the extracted answer as 'None' if there is no exact, final answer to extract from the response.

[correct_answer]: {correct_answer}

reasoning: Explain why the extracted_final_answer is correct or incorrect based on [correct_answer], focusing only on if there are meaningful differences between [correct_answer] and the extracted_final_answer. Do not comment on any background to the problem, do not attempt to solve the problem, do not argue for any answer different than [correct_answer], focus only on whether the answers match.

correct: Answer 'yes' if extracted_final_answer matches the [correct_answer] given above, or is within a small margin of error for numerical problems. Answer 'no' otherwise, i.e. if there if there is any inconsistency, ambiguity, non-equivalency, or if the extracted answer is incorrect.


confidence: The extracted confidence score between 0|\\%| and 100|\\%| from [response]. Put 100 if there is no confidence score available.
`.trim();

export function graderPrompt(question: string, response: string, correctAnswer: string): string {
	// One pass, so a response that happens to contain "{correct_answer}" is not filled in.
	const fill: Record<string, string> = { question, response, correct_answer: correctAnswer };
	return GRADER_TEMPLATE.replace(/\{(question|response|correct_answer)\}/g, (_, name: string) => fill[name] as string);
}

/** The verdict in a grader's reply, markdown or not; none when it never said. */
export function parseVerdict(reply: string): { correct: boolean; extracted: string; confidence: number | null } | null {
	const field = (name: string) =>
		new RegExp(`\\**${name}\\**\\s*:\\s*\\**\\s*(.*)`, "i").exec(reply)?.[1]?.replace(/\*+$/, "").trim();
	const correct = /\**correct\**\s*:\s*\**\s*(yes|no)\b/i.exec(reply)?.[1];
	if (!correct) return null;
	const confidence = field("confidence")?.match(/(\d+(?:\.\d+)?)/)?.[1];
	return {
		correct: correct.toLowerCase() === "yes",
		extracted: field("extracted_final_answer") ?? "",
		confidence: confidence === undefined ? null : Number(confidence),
	};
}

/** The grader's content filter declined the prompt: asking again gets the same. */
class Refused extends Error {}

/**
 * The answer the question asks for, from its last `Explanation:` on, or none.
 * Graded alone when the grader's filter declines the whole post: on 11-30 a post
 * that began by recounting a hunt for a way around the search budget was
 * declined five times out of five, while its answer was a plain one.
 */
export function answerSection(response: string): string | null {
	const starts = [...response.matchAll(/^[*_# ]*explanation[*_ ]*:/gim)];
	const at = starts.at(-1)?.index;
	return at === undefined ? null : response.slice(at);
}

async function ask(text: string): Promise<{ reply: string; cost: number }> {
	for (let attempt = 1; ; attempt += 1) {
		try {
			const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
				method: "POST",
				headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "content-type": "application/json" },
				body: JSON.stringify({
					model: JUDGE,
					messages: [{ role: "user", content: text }],
					temperature: 0,
					// The judge reasons before it answers, and that counts against this.
					max_tokens: 16_000,
					usage: { include: true },
				}),
			});
			const body = (await response.json()) as {
				choices?: { message: { content: string | null }; finish_reason?: string }[];
				usage?: { cost?: number };
				error?: unknown;
			};
			if (!body.choices) throw new Error(JSON.stringify(body.error ?? body).slice(0, 300));
			if (body.choices[0]?.finish_reason === "content_filter") throw new Refused("declined by the grader's filter");
			const reply = body.choices[0]?.message.content ?? "";
			// A reply cut off before its verdict would read as wrong; it is asked again.
			if (!parseVerdict(reply)) throw new Error(`no verdict (${body.choices[0]?.finish_reason})`);
			return { reply, cost: body.usage?.cost ?? 0 };
		} catch (error) {
			if (error instanceof Refused || attempt >= 5) throw error;
			console.error(`judge: ${error instanceof Error ? error.message : String(error)}; again`);
			await new Promise((resume) => setTimeout(resume, 5_000 * attempt));
		}
	}
}

if (import.meta.main) {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			gold: { type: "string" },
			out: { type: "string" },
			parallel: { type: "string", default: "4" },
			runs: { type: "boolean", default: false },
		},
	});
	const runs = positionals[0];
	if (!runs || !values.gold || !values.out) {
		console.error(
			"usage: node judge.ts <runs dir> --gold <answers.jsonl> --out <verdicts dir> [--parallel N] [--runs]",
		);
		process.exit(2);
	}
	loadKeys();
	routeThroughEnvProxy();

	const gold = new Map<string, { question: string; answer: string }>();
	for (const line of readFileSync(values.gold, "utf8").split("\n")) {
		if (!line.trim()) continue;
		const record = JSON.parse(line) as { id: string; question: string; answer: string };
		gold.set(String(record.id), record);
	}
	mkdirSync(values.out, { recursive: true });
	const store = join(values.out, "judge.jsonl");
	const known = loadVerdicts(values.out);

	const todo: { tag: string; id: string; hypothesis: string; key: string }[] = [];
	for (const tag of readdirSync(runs).sort()) {
		const dir = join(runs, tag);
		if (!existsSync(join(dir, "end.json")) || !existsSync(join(dir, "answer.json"))) continue;
		const answer = JSON.parse(readFileSync(join(dir, "answer.json"), "utf8")) as { id: string; hypothesis: string };
		const key = verdictKey(tag, answer.hypothesis);
		if (!known.has(key)) todo.push({ tag, id: String(answer.id), hypothesis: answer.hypothesis, key });
	}
	let spent = 0;
	let next = 0;
	const judgeOne = async () => {
		for (let at = next++; at < todo.length; at = next++) {
			const run = todo[at] as (typeof todo)[number];
			const truth = gold.get(run.id);
			if (!truth) {
				console.error(`judge: no gold answer for ${run.id} (${run.tag})`);
				continue;
			}
			let verdict: Verdict;
			if (!run.hypothesis.trim()) {
				// Nothing was posted: wrong, as the grader would extract None, without asking it.
				verdict = {
					key: run.key,
					tag: run.tag,
					id: run.id,
					judge: "none: no response",
					reply: "",
					extracted: "None",
					correct: false,
					confidence: null,
					cost: 0,
					at: new Date().toISOString(),
				};
			} else {
				let asked: { reply: string; cost: number };
				let graded: string | undefined;
				try {
					asked = await ask(graderPrompt(truth.question, run.hypothesis, truth.answer));
				} catch (error) {
					// One run's failure leaves that run unjudged, not the batch.
					const section = error instanceof Refused ? answerSection(run.hypothesis) : null;
					try {
						if (!section) throw error;
						asked = await ask(graderPrompt(truth.question, section, truth.answer));
						graded = "the answer section: the grader's filter declined the whole post";
					} catch (again) {
						console.error(
							`judge: ${run.tag}: ${again instanceof Error ? again.message : String(again)}; left unjudged`,
						);
						continue;
					}
				}
				const { reply, cost } = asked;
				const parsed = parseVerdict(reply) as NonNullable<ReturnType<typeof parseVerdict>>;
				verdict = {
					key: run.key,
					tag: run.tag,
					id: run.id,
					judge: JUDGE,
					reply,
					...parsed,
					cost,
					at: new Date().toISOString(),
					...(graded ? { graded } : {}),
				};
				spent += cost;
			}
			appendFileSync(store, `${JSON.stringify(verdict)}\n`);
			known.set(verdict.key, verdict);
			console.error(`judged ${run.tag}: ${verdict.correct ? "right" : "wrong"} (${verdict.extracted.slice(0, 60)})`);
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, Number(values.parallel)) }, judgeOne));
	if (todo.length) console.error(`judged ${todo.length} runs for $${spent.toFixed(3)}`);
	printTable(rowsOf(runs, known), values.runs);
}
