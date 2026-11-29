/** One BrowseComp-Plus question on stock pi: the same message as `run.ts`, one `pi --mode rpc` prompt.
 *
 *     node browsecomp/pi.ts --question q/770.json --out <run dir> --context 64000
 *
 * pi works with its bash tool, where the box's `search` and `get_document`
 * are, until it settles, or `--steps` model calls, `--max-cost` dollars or
 * `--max-minutes` pass. The person reads only a team chat: what reaches them
 * is what the agent sends with `im post "…"`, which its AGENTS.md describes,
 * as `../longmemeval/pi.ts` has it. pi compacts its transcript when it passes
 * the context (the window is the context plus a reserve of 65,536, as the
 * marathon's IM mode sets it); each compaction is in `compactions.jsonl`.
 *
 * With `--run-as <account>` (as `run.sh` runs it) pi itself runs under that
 * account, so its file tools reach no further than its shell: its settings,
 * sessions and chat are in `<workdir>/.pi`, its code is read from `--modules`
 * (the repository's `node_modules`, mounted where the account can read it),
 * and the key stays in this process, which pi reaches as a local proxy. The
 * proxy passes chat completions for the run's model and nothing else, without
 * OpenRouter's web plugins: the account can reach it too, and the answers are
 * on the open web.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { accountOf } from "@bottega/core/operator.ts";
import { loadKeys } from "@bottega/host/store.ts";
import { argsOf, load, noUsage, open, questionMessage, routingOf, type Usage } from "./feed.ts";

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
		context: { type: "string", default: "64000" },
		steps: { type: "string", default: "100" },
		"max-cost": { type: "string", default: "1" },
		"max-minutes": { type: "string", default: "180" },
	},
});
if (!values.question || !values.out) {
	console.error("usage: node pi.ts --question <file> --out <dir> [--context N] [--steps N] [--max-cost $]");
	process.exit(2);
}

loadKeys();
const q = load(values.question);
const cap = Number(values.steps);
const maxCost = Number(values["max-cost"]);
const maxMinutes = Number(values["max-minutes"]);
const rec = open(
	values.out,
	{
		harness: "pi",
		question: q.id,
		provider: values.provider,
		model: values.model,
		thinking: values.thinking,
		context: Number(values.context),
		steps: cap,
		maxCost,
		maxMinutes,
		...(routingOf() ? { routing: routingOf() } : {}),
	},
	values.workdir,
);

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

/**
 * A request the proxy passes on, as OpenRouter gets it: a chat completion for
 * the run's model and nothing else, with no web search however it is asked
 * for (a plugin, the search options, or an `:online` model).
 */
function confined(path: string, body: Buffer | undefined, model: string): Buffer | undefined {
	if (!path.startsWith("/api/v1/chat/completions") || !body) return undefined;
	let request: Record<string, unknown>;
	try {
		request = JSON.parse(body.toString("utf8"));
	} catch {
		return undefined;
	}
	if (request.model !== model) return undefined;
	delete request.plugins;
	delete request.web_search_options;
	return Buffer.from(JSON.stringify(request));
}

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
			const body = confined(request.url ?? "", chunks.length ? Buffer.concat(chunks) : undefined, values.model);
			if (request.method !== "POST" || !body) {
				appendFileSync(
					join(rec.out, "pi", "proxy.log"),
					`${new Date().toISOString()} refused ${request.method} ${request.url}\n`,
				);
				response.writeHead(403);
				response.end();
				return;
			}
			const headers = new Headers();
			for (const [name, value] of Object.entries(request.headers)) {
				if (["host", "connection", "content-length", "authorization", "accept-encoding"].includes(name)) continue;
				if (typeof value === "string") headers.set(name, value);
			}
			headers.set("authorization", `Bearer ${process.env.OPENROUTER_API_KEY}`);
			const answer = await fetch(`${upstream}${request.url}`, { method: "POST", headers, body });
			const back: Record<string, string> = {};
			answer.headers.forEach((value, name) => {
				if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name))
					back[name] = value;
			});
			response.writeHead(answer.status, back);
			// An answer the far side cuts off midway is cut off for pi too, which asks again; unhandled, it ended the run.
			if (answer.body) await pipeline(Readable.fromWeb(answer.body as never), response);
			else response.end();
		} catch (error) {
			appendFileSync(join(rec.out, "pi", "proxy.log"), `${new Date().toISOString()} ${String(error)}\n`);
			if (response.headersSent) response.destroy();
			else response.writeHead(502).end();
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

function posts(): string[] {
	if (!existsSync(chat)) return [];
	return readFileSync(chat, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => (JSON.parse(line) as { text: string }).text);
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

/** What pi last wrote as text: not an answer (that is `im post`), but what it would have said. */
let lastText = "";
/** Why pi's last answer stopped: `length` is an answer cut at the output limit, after which pi does not ask again. */
let lastStop = "";

/** The run's end, with whatever the agent has posted by then. */
function finish(how: string, extra: Record<string, unknown> = {}): void {
	if (rec.ended) return;
	rec.answer(posts(), { ended: how, final_text: lastText });
	rec.end(how, extra);
	child.kill();
	console.log(`ended: ${how} · ${rec.steps} steps · $${rec.usage.cost.toFixed(3)} · largest prompt ${rec.maxPrompt}`);
	console.log(`answer: ${posts().at(-1)?.slice(0, 300) ?? "(none)"}`);
}

setTimeout(() => {
	finish("time");
	process.exit(4);
}, maxMinutes * 60_000).unref();

/** One prompt: in, events out until pi settles; aborted past the cap, the cost or the minutes. */
function prompt(text: string): Promise<{ turns: number; failed: number; capped: boolean }> {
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
				const said = m.content
					.flatMap((block) => (block.type === "text" ? [block.text ?? ""] : []))
					.join("")
					.trim();
				if (said) lastText = said;
				lastStop = m.stopReason ?? "";
				if (m.stopReason === "error") failed += 1;
				rec.step({
					turn: turns,
					ms: Date.now() - turnStart,
					calls: m.content.flatMap((block) =>
						block.type === "toolCall" ? [{ name: block.name ?? "", args: argsOf(block.arguments) }] : [],
					),
					text: said.slice(0, 300),
					...(m.stopReason === "error" ? { failed: true } : {}),
					...(m.stopReason === "length" ? { stop: "length" } : {}),
					usage: usageOf(m.usage),
				});
				if ((rec.steps >= cap || rec.usage.cost > maxCost) && !capped) {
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
				// A compaction is a model call too: its cost is the run's, not a step.
				rec.usage.input += spent.input;
				rec.usage.output += spent.output;
				rec.usage.cacheRead += spent.cacheRead;
				rec.usage.cacheWrite += spent.cacheWrite;
				rec.usage.cost += spent.cost;
				rec.log("compactions.jsonl", {
					afterStep: rec.steps,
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

console.log(
	`browsecomp on pi · ${q.id} · ${values.model} · compacts past ${context}, keeps ${keep} · ` +
		`${cap} steps, $${maxCost}, ${maxMinutes} min · ${rec.meta.commit}`,
);
// A prompt every turn of which failed — an outage — is sent again after a wait, for up to half an hour.
let waited = 0;
let result = await prompt(questionMessage(q));
for (let wait = 30_000; result.turns > 0 && result.turns === result.failed; wait = Math.min(wait * 2, 300_000)) {
	if (waited >= 30 * 60_000) break;
	console.error(`pi: every turn failed; asking again in ${wait / 1000} s`);
	await new Promise((resume) => setTimeout(resume, wait));
	waited += wait;
	result = await prompt(questionMessage(q));
}
const how =
	result.turns > 0 && result.turns === result.failed
		? "error: no answer from the provider for 30 minutes"
		: rec.usage.cost > maxCost
			? "cost"
			: result.capped
				? "cap"
				: lastStop === "length"
					? "length: the last answer was cut at the output limit, and pi stopped"
					: "yielded";
const compactions = existsSync(join(rec.out, "compactions.jsonl"))
	? readFileSync(join(rec.out, "compactions.jsonl"), "utf8").split("\n").filter(Boolean).length
	: 0;
finish(how, { compactions });
process.exit(how.startsWith("error") ? 1 : 0);
