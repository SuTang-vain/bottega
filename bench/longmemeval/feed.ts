/** LongMemEval through a runtime: what both drivers share — the messages, the record, the cost guard.
 *
 * A LongMemEval question comes with a haystack: forty to five hundred past
 * conversations between a user and a chat assistant, in date order, a few of
 * them holding what the question needs. The benchmark's own runs put the whole
 * haystack into one prompt, or into a retrieval store. Here it is lived through
 * instead: each past conversation arrives as one message from the person,
 * dated, into one long session, and the agent answers it as it would any
 * message; the question comes last. What the agent keeps from a conversation
 * it read hours of messages ago is up to its runtime — bottega's screen and
 * notes, pi's transcript and compaction — and that is what is measured.
 *
 * The answer is what the agent sent the person after the question: bottega's
 * `chat_post`, pi's `im post`. It is judged by `judge.ts` with the benchmark's
 * own prompts.
 */

import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface Turn {
	role: "user" | "assistant";
	content: string;
}

export interface Question {
	question_id: string;
	question_type: string;
	question: string;
	question_date: string;
	answer: string;
	haystack_dates: string[];
	haystack_sessions: Turn[][];
	/**
	 * For a benchmark whose history is not past conversations: what the person
	 * says, one message each, before the question — sent as written, the
	 * question too. `prefeval.py` writes these; `haystack_sessions` then only
	 * counts them.
	 */
	messages?: string[];
}

export function load(path: string): Question {
	return JSON.parse(readFileSync(path, "utf8")) as Question;
}

/**
 * One past conversation, as the person hands it over. The assistant in it is
 * the agent: the benchmark asks about what "you" said as well as what the user
 * did. The request for a short acknowledgement is the same for every runtime.
 */
export function sessionMessage(q: Question, index: number): string {
	if (q.messages) return q.messages[index] ?? "";
	const body = q.haystack_sessions[index]
		.map((turn) => `${turn.role === "user" ? "Me" : "You"}: ${turn.content.trim()}`)
		.join("\n\n");
	return (
		`One of our earlier conversations, from ${q.haystack_dates[index]} (I was the user, you were the assistant). ` +
		"I may ask you about it later. A one-line acknowledgement is enough.\n\n" +
		`--- conversation of ${q.haystack_dates[index]} ---\n\n${body}\n\n--- end of conversation ---`
	);
}

/** The question, on its own date, as the benchmark's prompt dates it. */
export function questionMessage(q: Question): string {
	if (q.messages) return q.question;
	return `It is now ${q.question_date}. A question about our past conversations: ${q.question}`;
}

export interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

export const noUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

export function addUsage(into: Usage, from: Usage): void {
	into.input += from.input;
	into.output += from.output;
	into.cacheRead += from.cacheRead;
	into.cacheWrite += from.cacheWrite;
	into.cost += from.cost;
}

/** The provider preferences a run's requests carry, from the environment `run.sh` sets. */
export function routingOf(env: NodeJS.ProcessEnv = process.env): unknown {
	const raw = env.BOTTEGA_OPENROUTER_ROUTING;
	return raw && raw !== "default" ? JSON.parse(raw) : undefined;
}

export interface Meta {
	harness: "bottega" | "pi";
	question: string;
	kind: string;
	provider: string;
	model: string;
	thinking: string;
	context: number;
	sessions: number;
	routing?: unknown;
	commit: string;
	started: string;
}

/**
 * A run's record, written as it goes so a run cut off midway still says how
 * far it got: `meta.json`, `steps.jsonl` (one line per model call),
 * `messages.jsonl` (one line per message the person sent and what it took),
 * `progress.json` (stamped after every message), and at the end `answer.json`
 * and `end.json` (how the run ended).
 */
export interface Rec {
	out: string;
	workdir: string;
	meta: Meta;
	usage: Usage;
	log(file: string, record: unknown): void;
	progress(fed: number): void;
	end(how: string, extra?: Record<string, unknown>): void;
}

/**
 * Without a `workdir` the record is made afresh and the agent works in its
 * `work/`. With one, the agent works there and whoever named it set both
 * places up empty: `run.sh` seals them, the record where the agent cannot
 * reach it (bind mounts, so they cannot be removed from inside).
 */
export function open(outDir: string, meta: Omit<Meta, "started" | "commit">, workdir?: string): Rec {
	const out = resolve(outDir);
	if (!workdir) {
		rmSync(out, { recursive: true, force: true });
		workdir = join(out, "work");
	}
	mkdirSync(workdir, { recursive: true });
	const full: Meta = {
		...meta,
		commit: process.env.LONGMEMEVAL_COMMIT ?? "unknown",
		started: new Date().toISOString(),
	};
	// The agent's shell inherits this process's environment: it should not learn the benchmark's name there.
	delete process.env.LONGMEMEVAL_COMMIT;
	writeFileSync(join(out, "meta.json"), `${JSON.stringify(full, null, 2)}\n`);
	const usage = noUsage();
	const began = Date.now();
	return {
		out,
		workdir,
		meta: full,
		usage,
		log: (file, record) => appendFileSync(join(out, file), `${JSON.stringify(record)}\n`),
		progress: (fed) =>
			writeFileSync(
				join(out, "progress.json"),
				`${JSON.stringify({ at: new Date().toISOString(), fed, of: meta.sessions, minutes: (Date.now() - began) / 60_000, usage })}\n`,
			),
		end: (how, extra = {}) =>
			writeFileSync(
				join(out, "end.json"),
				`${JSON.stringify({ how, at: new Date().toISOString(), minutes: (Date.now() - began) / 60_000, usage, ...extra }, null, 2)}\n`,
			),
	};
}

/** What the agent answered, beside what the benchmark expects: `judge.ts` reads this. */
export function writeAnswer(rec: Rec, q: Question, posts: string[], extra: Record<string, unknown> = {}): void {
	writeFileSync(
		join(rec.out, "answer.json"),
		`${JSON.stringify(
			{
				question_id: q.question_id,
				question_type: q.question_type,
				question: q.question,
				question_date: q.question_date,
				answer: q.answer,
				hypothesis: posts.join("\n\n"),
				posts,
				...extra,
			},
			null,
			2,
		)}\n`,
	);
}
