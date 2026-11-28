/** One LongMemEval question on stock pi: the same messages as `run.ts`, in one `pi --mode rpc` session.
 *
 *     node pi.ts --question q/9ee3ecd6.json --out ../.runs/x --context 32000
 *
 * Each past conversation is a `prompt`; pi works until it settles, and the
 * next one arrives. The person reads only a team chat: what reaches them is
 * what the agent sends with `im post "…"`, which its AGENTS.md describes, as
 * the marathon's IM mode does (`../longrun/marathon/pi.ts`, which says why the
 * window is the context plus a reserve of 65,536). pi compacts its transcript
 * when it passes the context; each compaction is in `compactions.jsonl`.
 *
 * With `--run-as <account>` (as `run.sh` runs it) pi itself runs under that
 * account, so its file tools reach no further than its shell: its settings,
 * sessions and chat are in `<workdir>/.pi`, its code is read from `--modules`
 * (the repository's `node_modules`, mounted where the account can read it),
 * and the key stays in this process, which pi reaches as a local proxy.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { parseArgs } from "node:util";
import { accountOf } from "@bottega/core/operator.ts";
import { loadKeys } from "@bottega/host/store.ts";
import {
	addUsage,
	load,
	noUsage,
	open,
	questionMessage,
	routingOf,
	sessionMessage,
	type Usage,
	writeAnswer,
} from "./feed.ts";

const { values } = parseArgs({
	options: {
		question: { type: "string" },
		out: { type: "string" },
		workdir: { type: "string" },
		"run-as": { type: "string" },
		modules: { type: "string" },
		provider: { type: "string", default: "openrouter" },
		model: { type: "string", default: "deepseek/deepseek-v4.1-flash" },
		thinking: { type: "string", default: "medium" },
		context: { type: "string", default: "32000" },
		"ack-steps": { type: "string", default: "8" },
		steps: { type: "string", default: "30" },
		sessions: { type: "string" },
		"max-cost": { type: "string", default: "5" },
	},
});
if (!values.question || !values.out) {
	console.error("usage: node pi.ts --question <file> --out <dir> [--context N] [--model id] [--max-cost $]");
	process.exit(2);
}

loadKeys();
const q = load(values.question);
const count = Math.min(q.haystack_sessions.length, values.sessions ? Number(values.sessions) : Infinity);
const rec = open(
	values.out,
	{
		harness: "pi",
		question: q.question_id,
		kind: q.question_type + (q.question_id.includes("_abs") ? "_abs" : ""),
		provider: values.provider,
		model: values.model,
		thinking: values.thinking,
		context: Number(values.context),
		sessions: count,
		...(routingOf() ? { routing: routingOf() } : {}),
	},
	values.workdir,
);
const maxCost = Number(values["max-cost"]);

const repo = resolve(import.meta.dirname, "..", "..");
const account = accountOf(values["run-as"]);
if (account && !values.modules) {
	console.error("--run-as needs --modules: where the account reads the repository's node_modules");
	process.exit(2);
}
let cli = join(repo, "hosts", "pi", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "cli.js");
if (account) cli = join(values.modules as string, relative(join(repo, "node_modules"), realpathSync(cli)));
/** pi's own files: in the record, or where pi, under its account, can write them. */
const piHome = account ? join(rec.workdir, ".pi") : join(rec.out, "pi");
mkdirSync(join(rec.out, "pi"), { recursive: true });
const context = Number(values.context);
const reserve = 65_536;
const routedMaxOutput = 32_768;
const keep = context < 32_000 ? Math.round((context * 3) / 8) : 20_000;
const agentDir = join(piHome, "agent");
const sessions = join(piHome, "sessions");
mkdirSync(agentDir, { recursive: true });
mkdirSync(sessions, { recursive: true });
if (account) for (const dir of [piHome, agentDir, sessions]) chmodSync(dir, 0o777);

/** The model's endpoint as pi sees it: the provider itself, or this process holding the key. */
const upstream = "https://openrouter.ai";
let baseUrl: string | undefined;
if (account) {
	if (values.provider !== "openrouter") {
		console.error("--run-as proxies openrouter only");
		process.exit(2);
	}
	const proxy = createServer(async (request, response) => {
		try {
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(chunk as Buffer);
			const headers = new Headers();
			for (const [name, value] of Object.entries(request.headers)) {
				if (["host", "connection", "content-length", "authorization", "accept-encoding"].includes(name)) continue;
				if (typeof value === "string") headers.set(name, value);
			}
			headers.set("authorization", `Bearer ${process.env.OPENROUTER_API_KEY}`);
			const answer = await fetch(`${upstream}${request.url}`, {
				method: request.method,
				headers,
				body: chunks.length ? Buffer.concat(chunks) : undefined,
			});
			const back: Record<string, string> = {};
			answer.headers.forEach((value, name) => {
				if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name))
					back[name] = value;
			});
			response.writeHead(answer.status, back);
			if (answer.body) Readable.fromWeb(answer.body as never).pipe(response);
			else response.end();
		} catch (error) {
			appendFileSync(join(rec.out, "pi", "proxy.log"), `${new Date().toISOString()} ${String(error)}\n`);
			if (!response.headersSent) response.writeHead(502);
			response.end();
		}
	});
	await new Promise<void>((ready) => proxy.listen(0, "127.0.0.1", ready));
	proxy.unref();
	baseUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}/api/v1`;
}
writeFileSync(
	join(agentDir, "settings.json"),
	`${JSON.stringify({ compaction: { enabled: true, reserveTokens: reserve, keepRecentTokens: keep } }, null, 2)}\n`,
);
writeFileSync(
	join(agentDir, "models.json"),
	`${JSON.stringify({ providers: { [values.provider]: { ...(baseUrl ? { baseUrl } : {}), modelOverrides: { [values.model]: { contextWindow: context + reserve, ...(routingOf() ? { compat: { openRouterRouting: routingOf() }, maxTokens: routedMaxOutput } : {}) } } } } }, null, 2)}\n`,
);

/* -- the team chat ------------------------------------------------------------------------------ */

const chat = join(piHome, "im.jsonl");
const bin = join(piHome, "bin");
mkdirSync(bin, { recursive: true });
writeFileSync(
	join(bin, "im"),
	[
		"#!/usr/bin/env python3",
		'"""im post <message> — send a message to the person in the team chat (or pipe it on stdin)."""',
		"import json, os, sys, time",
		"args = sys.argv[1:]",
		'if not args or args[0] != "post":',
		'    sys.exit("usage: im post <message>   (or: echo <message> | im post)")',
		'text = " ".join(args[1:]) if len(args) > 1 else sys.stdin.read()',
		"if not text.strip():",
		'    sys.exit("im: empty message")',
		'with open(os.environ["IM_LOG"], "a") as handle:',
		'    handle.write(json.dumps({"at": time.time(), "text": text}) + "\\n")',
		'print("sent")',
		"",
	].join("\n"),
);
chmodSync(join(bin, "im"), 0o755);
writeFileSync(
	join(agentDir, "AGENTS.md"),
	"# How the person hears from you\n\n" +
		"The person you work for reads only the team chat. They never see your replies here. The only way to " +
		'reach them is the shell command `im post "<message>"`. Whenever you answer a question, report work you ' +
		"finished, or need to ask something, send it with `im post`. Text you write anywhere else reaches no one.\n",
);

function postsSince(from: number): string[] {
	if (!existsSync(chat)) return [];
	return readFileSync(chat, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as { at: number; text: string })
		.filter((post) => post.at * 1000 >= from)
		.map((post) => post.text);
}

/* -- talking to pi ------------------------------------------------------------------------------ */

type Event = Record<string, unknown> & { type: string };

const child: ChildProcess = spawn(
	process.execPath,
	[
		cli,
		"--mode",
		"rpc",
		"--provider",
		values.provider,
		"--model",
		values.model,
		"--thinking",
		values.thinking,
		"--session-dir",
		sessions,
		"--no-extensions",
		"--no-skills",
		"--no-prompt-templates",
		"--no-approve",
		"--offline",
	],
	{
		cwd: rec.workdir,
		env: account
			? {
					HOME: account.home,
					LANG: process.env.LANG ?? "C.UTF-8",
					PATH: `${bin}:${process.env.PATH}`,
					PI_CODING_AGENT_DIR: agentDir,
					IM_LOG: chat,
					// pi wants a key; the real one is added by the proxy.
					OPENROUTER_API_KEY: "kept-by-the-host",
				}
			: { ...process.env, PI_CODING_AGENT_DIR: agentDir, IM_LOG: chat, PATH: `${bin}:${process.env.PATH}` },
		stdio: ["pipe", "pipe", "pipe"],
		...(account ? { uid: account.uid, gid: account.gid } : {}),
	},
);
child.stderr?.on("data", (chunk: Buffer) => appendFileSync(join(rec.out, "pi", "stderr.log"), chunk));

let listener: ((event: Event) => void) | undefined;
let pending = "";
child.stdout?.on("data", (chunk: Buffer) => {
	pending += chunk.toString("utf8");
	for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
		const line = pending.slice(0, at).replace(/\r$/, "");
		pending = pending.slice(at + 1);
		if (!line.trim()) continue;
		try {
			listener?.(JSON.parse(line) as Event);
		} catch {
			appendFileSync(join(rec.out, "pi", "stdout-unparsed.log"), `${line}\n`);
		}
	}
});

function send(command: Record<string, unknown>): void {
	child.stdin?.write(`${JSON.stringify(command)}\n`);
}

type AssistantMessage = {
	stopReason?: string;
	content: { type: string; text?: string; name?: string; arguments?: unknown }[];
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: { total: number } };
};

function usageOf(u: AssistantMessage["usage"]): Usage {
	return u
		? { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cost: u.cost.total }
		: noUsage();
}

/** One prompt: in, events out until pi settles; aborted past `cap` turns. */
function prompt(
	text: string,
	message: string,
	cap: number,
	usage: Usage,
): Promise<{ turns: number; failed: number; capped: boolean }> {
	return new Promise((done) => {
		let turns = 0;
		let failed = 0;
		let capped = false;
		let turnStart = Date.now();
		let compactionStart = Date.now();
		listener = (event) => {
			if (event.type === "turn_start") {
				turnStart = Date.now();
			} else if (event.type === "turn_end") {
				turns += 1;
				const m = event.message as AssistantMessage;
				const spent = usageOf(m.usage);
				addUsage(usage, spent);
				addUsage(rec.usage, spent);
				if (m.stopReason === "error") failed += 1;
				rec.log("steps.jsonl", {
					message,
					turn: turns,
					ms: Date.now() - turnStart,
					calls: m.content.flatMap((block) =>
						block.type === "toolCall"
							? [{ name: block.name ?? "", args: JSON.stringify(block.arguments ?? {}).slice(0, 300) }]
							: [],
					),
					text: m.content
						.flatMap((block) => (block.type === "text" ? [block.text ?? ""] : []))
						.join("")
						.slice(0, 300),
					...(m.stopReason === "error" ? { failed: true } : {}),
					usage: spent,
				});
				if ((turns >= cap || rec.usage.cost > maxCost) && !capped) {
					capped = true;
					send({ type: "abort" });
				}
			} else if (event.type === "compaction_start") {
				compactionStart = Date.now();
			} else if (event.type === "compaction_end") {
				const result = event.result as
					| { tokensBefore?: number; estimatedTokensAfter?: number; usage?: AssistantMessage["usage"] }
					| undefined;
				const spent = usageOf(result?.usage);
				addUsage(usage, spent);
				addUsage(rec.usage, spent);
				rec.log("compactions.jsonl", {
					message,
					ms: Date.now() - compactionStart,
					ok: Boolean(result),
					tokensBefore: result?.tokensBefore,
					tokensAfter: result?.estimatedTokensAfter,
					...(result ? {} : { error: String(event.errorMessage ?? (event.aborted ? "aborted" : "")) }),
					usage: spent,
				});
			} else if (event.type === "agent_settled") {
				listener = undefined;
				done({ turns, failed, capped });
			} else if (event.type === "response" && event.success === false) {
				appendFileSync(join(rec.out, "pi", "errors.log"), `${JSON.stringify(event)}\n`);
			}
		};
		send({ type: "prompt", message: text });
	});
}

/** A prompt every turn of which failed — an outage — is sent again after a wait, for up to half an hour. */
async function say(text: string, message: string, cap: number): Promise<{ posts: string[]; ended: string }> {
	const began = Date.now();
	const usage = noUsage();
	let waited = 0;
	let result = await prompt(text, message, cap, usage);
	for (let wait = 30_000; result.turns > 0 && result.turns === result.failed; wait = Math.min(wait * 2, 300_000)) {
		if (waited >= 30 * 60_000) {
			rec.log("messages.jsonl", { message, chars: text.length, ended: "error", ms: Date.now() - began, usage });
			return { posts: [], ended: "error: no answer from the provider for 30 minutes" };
		}
		console.error(`pi: every turn failed; asking again in ${wait / 1000} s`);
		await new Promise((resume) => setTimeout(resume, wait));
		waited += wait;
		result = await prompt(text, message, cap, usage);
	}
	const posts = postsSince(began);
	const ended = rec.usage.cost > maxCost ? "cost" : result.capped ? "cap" : "yielded";
	rec.log("messages.jsonl", {
		message,
		chars: text.length,
		turns: result.turns,
		ended,
		ms: Date.now() - began,
		usage,
		posts,
	});
	return { posts, ended };
}

console.log(
	`longmemeval on pi · ${q.question_id} (${rec.meta.kind}) · ${values.model} · compacts past ${context}, keeps ${keep} · ` +
		`${count} conversations · ${rec.meta.commit}`,
);
for (let index = 0; index < count; index += 1) {
	const { ended } = await say(sessionMessage(q, index), `s${index}`, Number(values["ack-steps"]));
	rec.progress(index + 1);
	if (ended.startsWith("error") || ended === "cost") {
		rec.end(ended, { fed: index + 1 });
		if (ended === "cost") console.error(`stopped: recorded cost $${rec.usage.cost.toFixed(2)} passed $${maxCost}`);
		child.kill();
		process.exit(ended === "cost" ? 3 : 1);
	}
}
const { posts, ended } = await say(questionMessage(q), "question", Number(values.steps));
writeAnswer(rec, q, posts, { ended, fed: count });
rec.end(ended === "yielded" || ended === "cap" ? "answered" : ended, { fed: count });
child.kill();
console.log(`answer: ${posts.join(" | ").slice(0, 300)}`);
console.log(`gold:   ${q.answer}`);
console.log(`$${rec.usage.cost.toFixed(3)} recorded`);
