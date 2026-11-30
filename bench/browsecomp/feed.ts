/** BrowseComp-Plus through a runtime: what both drivers share — the message, the record, the answer.
 *
 * A BrowseComp question is a puzzle whose answer is one short fact that takes
 * many searches to pin down. BrowseComp-Plus fixes the web to a corpus of
 * 100,195 documents and gives the agent two tools over it: `search` (the top 5
 * hits, each cut to its first 512 tokens) and `get_document` (one document,
 * whole). Here both are shell commands in the agent's box (`env/bcp.py`), and
 * the question is one message from the person: the benchmark's own query
 * template, with the tools named as commands. Search results fill a small
 * context in a few calls, so what a runtime does with tool output it has read
 * — bottega's windows, pi's transcript and compaction — is what is measured.
 *
 * The answer is what the agent sent the person: bottega's `chat_post`, pi's
 * `im post`. It is judged on this machine (`judge.ts`); the box never holds it.
 */

import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export interface Question {
	id: string;
	question: string;
}

export function load(path: string): Question {
	return JSON.parse(readFileSync(path, "utf8")) as Question;
}

/**
 * The benchmark's `QUERY_TEMPLATE` (search and get_document, with citations),
 * its tools named as the shell commands they are here, with the tools'
 * descriptions, the run's budget of requests (`env/bcp.py`), and the answer
 * sent to the person. The same for every runtime.
 */
export function questionMessage(q: Question): string {
	return [
		"You are a deep research agent. You need to answer the given question by interacting with a search engine, " +
			"using the `search` and `get_document` shell commands. Please perform reasoning and use the commands step " +
			"by step, in an interleaved manner. You may use the search and get_document commands multiple times.",
		"",
		'- `search "<query>"` performs a search on a knowledge source and prints the top 5 hits, each with its ' +
			"docid, score, url and snippet. The snippet contains the document's contents (truncated to its first 512 " +
			"tokens).",
		"- `get_document <docid>` prints the full document with that docid.",
		"",
		"Together the two commands answer 200 times for this question; after that they say the budget is used up.",
		"",
		`Question: ${q.question}`,
		"",
		"When you have your answer, send it to me in the following format:",
		"Explanation: {your explanation for your final answer. For this explanation section only, you should cite " +
			"your evidence documents inline by enclosing their docids in square brackets [] at the end of sentences. " +
			"For example, [20].}",
		"Exact Answer: {your succinct, final answer}",
		"Confidence: {your confidence score between 0% and 100% for your answer}",
	].join("\n");
}

/** The post that answers: the last one with an exact answer in it, or else the last one. */
export function finalAnswer(posts: string[]): string {
	for (let i = posts.length - 1; i >= 0; i -= 1)
		if (/exact answer\s*:/i.test(posts[i] as string)) return posts[i] as string;
	return posts.at(-1) ?? "";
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

/** The prompt a model call was sent, in tokens, as its provider counted it: read and written cache included. */
export const promptOf = (u: Usage): number => u.input + u.cacheRead + u.cacheWrite;

/** The provider preferences a run's requests carry, from the environment `run.sh` sets. */
export function routingOf(env: NodeJS.ProcessEnv = process.env): unknown {
	const raw = env.BOTTEGA_OPENROUTER_ROUTING;
	return raw && raw !== "default" ? JSON.parse(raw) : undefined;
}

export interface Meta {
	harness: "bottega" | "pi";
	question: string;
	provider: string;
	model: string;
	thinking: string;
	context: number;
	steps: number;
	maxCost: number;
	maxMinutes: number;
	routing?: unknown;
	commit: string;
	started: string;
}

/**
 * A run's record, written as it goes so a run cut off midway still says how
 * far it got: `meta.json`, `steps.jsonl` (one line per model call),
 * `progress.json` (stamped after every call: the heartbeat), and at the end
 * `answer.json` and `end.json` (how the run ended, what it took).
 */
export interface Rec {
	out: string;
	workdir: string;
	meta: Meta;
	usage: Usage;
	steps: number;
	/** The largest prompt of any call so far, in tokens. */
	maxPrompt: number;
	began: number;
	log(file: string, record: unknown): void;
	/** One model call: logged, counted, the heartbeat stamped, and a line on the console. */
	step(record: { usage: Usage; ms: number; calls: { name: string; args: string }[] } & Record<string, unknown>): void;
	answer(posts: string[], extra?: Record<string, unknown>): void;
	end(how: string, extra?: Record<string, unknown>): void;
	ended: boolean;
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
	mkdirSync(out, { recursive: true });
	mkdirSync(workdir, { recursive: true });
	const full: Meta = {
		...meta,
		commit: process.env.BROWSECOMP_COMMIT ?? "unknown",
		started: new Date().toISOString(),
	};
	// The agent's shell inherits this process's environment: it should not learn the benchmark's name there.
	delete process.env.BROWSECOMP_COMMIT;
	writeFileSync(join(out, "meta.json"), `${JSON.stringify(full, null, 2)}\n`);
	const began = Date.now();
	const minutes = () => (Date.now() - began) / 60_000;
	const rec: Rec = {
		out,
		workdir,
		meta: full,
		usage: noUsage(),
		steps: 0,
		maxPrompt: 0,
		began,
		ended: false,
		log: (file, record) => appendFileSync(join(out, file), `${JSON.stringify(record)}\n`),
		step(record) {
			rec.steps += 1;
			addUsage(rec.usage, record.usage);
			const prompt = promptOf(record.usage);
			rec.maxPrompt = Math.max(rec.maxPrompt, prompt);
			rec.log("steps.jsonl", { n: rec.steps, at: new Date().toISOString(), prompt, ...record });
			writeFileSync(
				join(out, "progress.json"),
				`${JSON.stringify({ at: new Date().toISOString(), steps: rec.steps, minutes: minutes(), maxPrompt: rec.maxPrompt, usage: rec.usage })}\n`,
			);
			const did = record.calls.map((call) => `${call.name} ${call.args.slice(0, 80)}`).join(" · ");
			console.log(
				`${new Date().toISOString().slice(11, 19)} step ${rec.steps} · ${(prompt / 1000).toFixed(1)}k prompt · ` +
					`$${rec.usage.cost.toFixed(3)} · ${did || "(no call)"}`,
			);
		},
		answer(posts, extra = {}) {
			writeFileSync(
				join(out, "answer.json"),
				`${JSON.stringify({ id: meta.question, hypothesis: finalAnswer(posts), posts, ...extra }, null, 2)}\n`,
			);
		},
		end(how, extra = {}) {
			if (rec.ended) return;
			rec.ended = true;
			writeFileSync(
				join(out, "end.json"),
				`${JSON.stringify({ how, at: new Date().toISOString(), minutes: minutes(), steps: rec.steps, maxPrompt: rec.maxPrompt, usage: rec.usage, ...extra }, null, 2)}\n`,
			);
		},
	};
	return rec;
}

/** A shell command's arguments as a step records them: long enough to audit what the agent ran. */
export const argsOf = (args: unknown): string => JSON.stringify(args ?? {}).slice(0, 2000);
