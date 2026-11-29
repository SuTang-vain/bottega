/** One BrowseComp-Plus question on bottega: one message from the person, worked until the agent ends its turn.
 *
 *     node browsecomp/run.ts --question q/770.json --out <run dir> --context 64000
 *     node browsecomp/run.ts --question q/770.json --out <run dir> --provider faux --script <file>   # no model
 *
 * The question is the person's message (`feed.ts`); the agent works with the
 * box's `search` and `get_document` until it ends its turn, or `--steps` model
 * calls, `--max-cost` dollars of recorded cost or `--max-minutes` pass. Its
 * answer is what it posted to the person. Run it in the box (`run.sh`): the
 * agent has a shell.
 *
 * With `--provider faux`, `--script` names a file of scripted turns, one
 * `json:` line each (`bottega/src/models.ts`), for the plumbing.
 */

import { readFileSync } from "node:fs";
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
import { argsOf, load, noUsage, open, questionMessage, routingOf, type Usage } from "./feed.ts";

const { values } = parseArgs({
	options: {
		question: { type: "string" },
		out: { type: "string" },
		/** Where the agent works, when not the record's `work/` (`run.sh` puts it out of the record's reach). */
		workdir: { type: "string" },
		provider: { type: "string", default: "openrouter" },
		model: { type: "string", default: "deepseek/deepseek-v4.1-flash" },
		thinking: { type: "string", default: "medium" },
		context: { type: "string", default: "64000" },
		steps: { type: "string", default: "100" },
		"max-cost": { type: "string", default: "1" },
		"max-minutes": { type: "string", default: "180" },
		script: { type: "string" },
	},
});
if (!values.question || !values.out) {
	console.error("usage: node run.ts --question <file> --out <dir> [--context N] [--steps N] [--max-cost $]");
	process.exit(2);
}

const faux = values.provider === "faux";
installStandardApps();
if (!faux) {
	loadKeys();
	routeThroughEnvProxy();
}

const q = load(values.question);
const cap = Number(values.steps);
const maxCost = Number(values["max-cost"]);
const maxMinutes = Number(values["max-minutes"]);
const rec = open(
	values.out,
	{
		harness: "bottega",
		question: q.id,
		provider: values.provider,
		model: faux ? "faux" : values.model,
		thinking: values.thinking,
		context: Number(values.context),
		steps: cap,
		maxCost,
		maxMinutes,
		...(routingOf() ? { routing: routingOf() } : {}),
	},
	values.workdir,
);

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
const ws: Workspace = await bootstrapWorkspace("browsecomp", config, {
	store: envStore(rec.out),
	cwd: rec.workdir,
	budget: screenFor(config),
});
sizeRoom(ws);
ws.data.interactive = true;
ws.save();
if (faux && values.script) {
	for (const line of readFileSync(values.script, "utf8").split("\n")) if (line.trim()) ws.pushScript(line);
}

const posts = (): string[] =>
	transcript(ws)
		.filter((turn) => turn.who === "agent")
		.map((turn) => turn.text);

/** The run's end, with whatever the agent has posted by then. */
function finish(how: string): void {
	if (rec.ended) return;
	rec.answer(posts(), { ended: how });
	rec.end(how);
	console.log(`ended: ${how} · ${rec.steps} steps · $${rec.usage.cost.toFixed(3)} · largest prompt ${rec.maxPrompt}`);
	console.log(`answer: ${posts().at(-1)?.slice(0, 300) ?? "(none)"}`);
}

// A run that outlives its minutes ends where it is, even in the middle of a step.
setTimeout(() => {
	finish("time");
	process.exit(4);
}, maxMinutes * 60_000).unref();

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

console.log(
	`browsecomp on bottega · ${q.id} · ${config.model} · context ${config.contextBudget} · ` +
		`${cap} steps, $${maxCost}, ${maxMinutes} min · ${rec.meta.commit}`,
);
personSays(ws, questionMessage(q), ws.data.step);
ws.save();
let how = "cap";
while (rec.steps < cap) {
	const t0 = Date.now();
	const report = await stepPatiently();
	if (!report) {
		how = "error: no answer from the provider for 30 minutes";
		break;
	}
	const u = report.usage;
	const spent: Usage = u
		? { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, cost: u.cost.total }
		: noUsage();
	rec.step({
		step: ws.data.step,
		ms: Date.now() - t0,
		calls: report.actions.map((action) => ({ name: action.name, args: argsOf(action.arguments) })),
		screenTokens: report.promptTokens,
		usage: spent,
	});
	if (report.idle) {
		how = "yielded";
		break;
	}
	if (rec.usage.cost > maxCost) {
		how = "cost";
		break;
	}
}
finish(how);
process.exit(how.startsWith("error") ? 1 : 0);
