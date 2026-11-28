/** One LongMemEval question on bottega: the haystack lived through in one session, then the question (`feed.ts`).
 *
 *     node run.ts --question q/9ee3ecd6.json --out ../.runs/x --context 32000
 *     node run.ts --question q/9ee3ecd6.json --out /tmp/x --provider faux --sessions 3   # the plumbing, no model
 *
 * Each past conversation is the person's next message; the agent works until
 * it ends its turn (or `--ack-steps`), and the next one arrives. After the
 * last, the question, with `--steps` to answer it. The run stops when its
 * recorded cost passes `--max-cost` dollars. Run it in a container (`run.sh`):
 * the agent has a shell.
 */

import { parseArgs } from "node:util";
import { DEFAULT_APPS, installStandardApps } from "@bottega/apps/index.ts";
import { bootstrapWorkspace } from "@bottega/core/actions.ts";
import { personSays, transcript } from "@bottega/core/roles.ts";
import { envStore } from "@bottega/core/store.ts";
import type { Workspace, WorkspaceConfig } from "@bottega/core/workspace.ts";
import { loadKeys } from "@bottega/host/store.ts";
import { screenFor, sizeRoom } from "bottega/config.ts";
import { step } from "bottega/loop.ts";
import { routeThroughEnvProxy } from "bottega/proxy.ts";
import type { Runtime } from "bottega/runtime.ts";
import { addUsage, load, noUsage, open, questionMessage, routingOf, sessionMessage, writeAnswer } from "./feed.ts";

const { values } = parseArgs({
	options: {
		question: { type: "string" },
		out: { type: "string" },
		/** Where the agent works, when not the record's `work/` (`run.sh` puts it out of the record's reach). */
		workdir: { type: "string" },
		provider: { type: "string", default: "openrouter" },
		model: { type: "string", default: "deepseek/deepseek-v4.1-flash" },
		thinking: { type: "string", default: "medium" },
		context: { type: "string", default: "32000" },
		/** Steps the agent may take on one past conversation before the next arrives. */
		"ack-steps": { type: "string", default: "8" },
		/** Steps it may take to answer the question. */
		steps: { type: "string", default: "30" },
		/** Only the first N past conversations: a rehearsal. */
		sessions: { type: "string" },
		"max-cost": { type: "string", default: "5" },
	},
});
if (!values.question || !values.out) {
	console.error("usage: node run.ts --question <file> --out <dir> [--context N] [--model id] [--max-cost $]");
	process.exit(2);
}

const faux = values.provider === "faux";
installStandardApps();
if (!faux) {
	loadKeys();
	routeThroughEnvProxy();
}

const q = load(values.question);
const count = Math.min(q.haystack_sessions.length, values.sessions ? Number(values.sessions) : Infinity);
const rec = open(
	values.out,
	{
		harness: "bottega",
		question: q.question_id,
		kind: q.question_type + (q.question_id.includes("_abs") ? "_abs" : ""),
		provider: values.provider,
		model: faux ? "faux" : values.model,
		thinking: values.thinking,
		context: Number(values.context),
		sessions: count,
		...(routingOf() ? { routing: routingOf() } : {}),
	},
	values.workdir,
);
const maxCost = Number(values["max-cost"]);

const config: WorkspaceConfig = {
	provider: values.provider,
	model: faux ? "faux" : values.model,
	workdir: rec.workdir,
	apps: [...DEFAULT_APPS],
	order: "stable",
	contextBudget: Number(values.context),
	runtime: {
		baseUrl: null,
		thinking: (faux || values.thinking === "off" ? null : values.thinking) as Runtime["thinking"],
		retries: 3,
	} satisfies Runtime,
};
const ws: Workspace = await bootstrapWorkspace("longmemeval", config, {
	store: envStore(rec.out),
	cwd: rec.workdir,
	budget: screenFor(config),
});
sizeRoom(ws);
ws.data.interactive = true;
ws.save();

/** A step the provider cannot answer is tried again after a wait, for up to half an hour. */
async function stepPatiently(): Promise<Awaited<ReturnType<typeof step>> | undefined> {
	let waited = 0;
	for (let wait = 30_000; ; wait = Math.min(wait * 2, 300_000)) {
		try {
			return await step(ws);
		} catch (error) {
			if (waited >= 30 * 60_000) return undefined;
			console.error(
				`step failed (${error instanceof Error ? error.message : String(error)}); again in ${wait / 1000} s`,
			);
			await new Promise((resume) => setTimeout(resume, wait));
			waited += wait;
		}
	}
}

/** One message from the person, worked on until the agent ends its turn or the cap. */
async function say(text: string, message: string, cap: number): Promise<{ posts: string[]; ended: string }> {
	const heard = transcript(ws).length;
	const began = Date.now();
	personSays(ws, text, ws.data.step);
	ws.save();
	const usage = noUsage();
	let steps = 0;
	let ended = "cap";
	while (steps < cap) {
		const t0 = Date.now();
		const report = await stepPatiently();
		if (!report) {
			ended = "error: no answer from the provider for 30 minutes";
			break;
		}
		steps += 1;
		const u = report.usage;
		const spent = u
			? { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cost: u.cost.total }
			: noUsage();
		addUsage(usage, spent);
		addUsage(rec.usage, spent);
		rec.log("steps.jsonl", {
			message,
			step: ws.data.step,
			ms: Date.now() - t0,
			calls: report.actions.map((action) => ({
				name: action.name,
				args: JSON.stringify(action.arguments ?? {}).slice(0, 300),
			})),
			promptTokens: report.promptTokens,
			usage: spent,
		});
		if (report.idle) {
			ended = "yielded";
			break;
		}
		if (rec.usage.cost > maxCost) {
			ended = "cost";
			break;
		}
	}
	const posts = transcript(ws)
		.slice(heard)
		.filter((turn) => turn.who === "agent")
		.map((turn) => turn.text);
	rec.log("messages.jsonl", { message, chars: text.length, steps, ended, ms: Date.now() - began, usage, posts });
	return { posts, ended };
}

console.log(
	`longmemeval on bottega · ${q.question_id} (${rec.meta.kind}) · ${config.model} · context ${config.contextBudget} · ` +
		`${count} conversations · ${rec.meta.commit}`,
);
for (let index = 0; index < count; index += 1) {
	const { ended } = await say(sessionMessage(q, index), `s${index}`, Number(values["ack-steps"]));
	rec.progress(index + 1);
	if (ended.startsWith("error")) {
		rec.end(ended, { fed: index + 1 });
		process.exit(1);
	}
	if (rec.usage.cost > maxCost) {
		rec.end("cost", { fed: index + 1 });
		console.error(`stopped: recorded cost $${rec.usage.cost.toFixed(2)} passed $${maxCost}`);
		process.exit(3);
	}
}
const { posts, ended } = await say(questionMessage(q), "question", Number(values.steps));
writeAnswer(rec, q, posts, { ended, fed: count });
rec.end(ended === "yielded" || ended === "cap" ? "answered" : ended, { fed: count });
console.log(`answer: ${posts.join(" | ").slice(0, 300)}`);
console.log(`gold:   ${q.answer}`);
console.log(`$${rec.usage.cost.toFixed(3)} recorded`);
