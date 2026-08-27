#!/usr/bin/env node
/** blit — an agent whose context is a screen of windows, redrawn each turn.
 *
 *     blit new <ws> --provider anthropic --model claude-sonnet-4-5
 *     blit say <ws> "find out why the build is slow"
 *     blit run <ws> --steps 20
 *
 * Everything else is instrumentation: `render` prints the exact prompt the model
 * will get, `budget` prices every window, `trace` replays the run, and
 * `open`/`wm`/`focus` let a human drive the workspace by hand.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { applyAction, bootstrapWorkspace, openWindow, toolsFor } from "./actions.ts";
import { ALL_APPS, DEFAULT_APPS, getApp, type AppCtx } from "./apps/index.ts";
import { accountId } from "./apps/channels/accounts.ts";
import { refreshCatalog } from "./catalog.ts";
import { loadEnv } from "./env.ts";
import { runSession, step, type StepReport } from "./loop.ts";
import { allModels, FAUX_PROVIDER, ModelError, resolveTarget, screenBudget } from "./models.ts";
import { customProviders, keyVar } from "./providers.ts";
import { systemPrompt } from "./prompt.ts";
import { composited, costs, estimateTokens, paintOrder, renderWorkspace, slice, stall, STALL_STOP } from "./render.ts";
import { userSays } from "./apps/channels/local.ts";
import { conversation } from "./conversation.ts";
import { converse } from "./chat.ts";
import { pickSession, runTui } from "./tui.ts";
import { traceMeta } from "./record.ts";
import { replayTrace } from "./replay.ts";
import { renderTraceHtml } from "./trace.ts";
import { findRuns, readRun } from "./watch.ts";
import { renderIndexHtml, renderRunHtml, type IndexRow } from "./watch-html.ts";
import { captureFrame, type Frame } from "./trajectory.ts";
import {
	DEFAULT_CONTEXT_BUDGET,
	DEFAULT_SCREEN_BUDGET,
	screenFromContext,
	push,
	Workspace,
	WorkspaceError,
	type Order,
	type WorkspaceConfig,
} from "./workspace.ts";

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const ORDERS = ["stable", "spatial"] as const;

class UsageError extends Error {}

type Options = NonNullable<ParseArgsConfig["options"]>;
type Values = Record<string, string | boolean | (string | boolean)[] | undefined>;

interface Command {
	summary: string;
	usage: string;
	options?: Options;
	run(values: Values, positionals: string[]): Promise<void> | void;
}

// -- helpers ------------------------------------------------------------------

function str(values: Values, name: string): string | undefined {
	const value = values[name];
	return typeof value === "string" ? value : undefined;
}

function flag(values: Values, name: string): boolean {
	return values[name] === true;
}

/**
 * A count, written the way people write context lengths: `256k`, `1M`, `128000`.
 *
 * Nobody says "two hundred and fifty six thousand tokens", and making them type
 * it is how `--context 25600` slips through and nobody notices for a whole sweep.
 */
function num(values: Values, name: string, fallback: number): number {
	const raw = str(values, name);
	if (raw === undefined) return fallback;
	const match = /^\s*([0-9]*\.?[0-9]+)\s*([kKmM])?\s*$/.exec(raw);
	if (!match) throw new UsageError(`--${name} must be a number, e.g. 256000, 256k or 1M (got '${raw}')`);
	const scale = { k: 1_000, m: 1_000_000 }[(match[2] ?? "").toLowerCase()] ?? 1;
	return Number(match[1]) * scale;
}

function choice<T extends string>(values: Values, name: string, allowed: readonly T[], fallback: T): T {
	const raw = str(values, name);
	if (raw === undefined) return fallback;
	if (!(allowed as readonly string[]).includes(raw)) {
		throw new UsageError(`--${name} must be one of: ${allowed.join(", ")} (got '${raw}')`);
	}
	return raw as T;
}

function requireWorkspace(positionals: string[]): Workspace {
	const name = positionals[0];
	if (!name) throw new UsageError("missing <workspace> argument");
	return Workspace.open(name);
}

/** Text from a positional, `--text`, `--file`, or stdin. */
function readText(values: Values, positional?: string): string {
	const text = str(values, "text") ?? positional;
	if (text !== undefined) return text;
	const file = str(values, "file");
	if (file) return readFileSync(file, "utf8");
	if (!process.stdin.isTTY) return readFileSync(0, "utf8");
	throw new UsageError("provide text via a positional arg, --text, --file, or stdin");
}

/** PASS/FAIL for a recorded trial, from the harness's own result file. */
function verdictOf(trajectoryDir: string): string {
	try {
		// <trial>/agent/trajectory -> <trial>/result.json
		const result = resolve(trajectoryDir, "..", "..", "result.json");
		if (!existsSync(result)) return "—";
		const data = JSON.parse(readFileSync(result, "utf8")) as {
			verifier_result?: { rewards?: Record<string, number> };
		};
		const rewards = data.verifier_result?.rewards;
		if (!rewards) return "—";
		return Object.values(rewards).every((v) => Number(v) >= 1) ? "PASS" : "FAIL";
	} catch {
		return "—";
	}
}

/** Tokens as anyone writes them back: 219262 → "219k", 1000000 → "1M". */
function human(tokens: number): string {
	if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 ? 2 : 0)}M`;
	if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
	return String(tokens);
}

/** The setting that was asked for, and the screen it actually bought. */
function budgetLine(ws: Workspace): string {
	const asked = ws.data.config.contextBudget;
	const screen = ws.data.viewport.budget;
	const overhead =
		estimateTokens(systemPrompt(ws.data.config.apps, ws.data.config.instructions ?? undefined)) +
		estimateTokens(JSON.stringify(toolsFor(ws.data.config.apps)));
	const capped = asked && screenFromContext(asked, overhead) > screen ? ", capped by the model" : "";
	return (
		`context=${asked ? human(asked) : "?"} → screen=~${screen.toLocaleString()} tok` +
		` (after ~${overhead.toLocaleString()} tok of prompt + schemas${capped})`
	);
}

function ctxOf(ws: Workspace): AppCtx {
	return { workdir: ws.data.config.workdir };
}

/** The chat window the user talks through, created on demand. */
async function chatWindow(ws: Workspace) {
	const existing = ws.windows.find((win) => win.app === "chat");
	if (existing) return existing;
	return await openWindow(ws, "chat", "user", ctxOf(ws));
}

function printStep(report: StepReport, verbose: boolean): void {
	console.log(`── step ${report.step} ── prompt ~${report.promptTokens} tok`);
	if (verbose && report.thinking) console.log(`thinking: ${report.thinking}`);
	if (report.text.trim()) console.log(report.text.trim());
	for (const action of report.actions) {
		console.log(`  · ${action.name} ${JSON.stringify(action.arguments)}`);
		console.log(`    → ${action.note}`);
	}
	console.log(
		`  prefix reused from last turn: ~${report.reusablePrefixTokens} tok ` +
			`(${(report.reusablePrefixShare * 100).toFixed(0)}% of the screen)` +
			(report.damaged.length ? ` · repainted: ${report.damaged.join(", ")}` : ""),
	);
	if (report.usage) {
		const { input, output, cacheRead, cacheWrite, cost } = report.usage;
		console.log(
			`  usage: in=${input + cacheRead + cacheWrite} out=${output} (cache r=${cacheRead} w=${cacheWrite}) ` +
				`$${cost.total.toFixed(5)}`,
		);
	}
	if (report.idle) console.log("  status: idle — the step called nothing, which ends the turn");
}

// -- commands -----------------------------------------------------------------

/** Create a workspace and open the windows a session cannot start without. */
async function createWorkspace(name: string, values: Values, cwd?: string): Promise<Workspace> {
	const provider = str(values, "provider");
	if (!provider) throw new UsageError("--provider is required (`blit models` lists what pi ships)");
	const workdir = resolve(str(values, "workdir") ?? process.cwd());
	if (!existsSync(workdir)) mkdirSync(workdir, { recursive: true });
	const instructionsFile = str(values, "instructions-file");
	const thinking = choice(values, "thinking", THINKING_LEVELS, "off");
	const apps = (str(values, "apps") ?? DEFAULT_APPS.join(",")).split(",").map((a) => a.trim()).filter(Boolean);
	// `--slack <name>` is one entry in the accounts map, not a field of its own:
	// the core config should not learn the name of every chat service anyone
	// installs. A second service adds a flag here and nothing else.
	const accounts: Record<string, string> = {};
	const slack = str(values, "slack")?.trim();
	if (slack) accounts.slack = accountId(slack);
	for (const app of apps) getApp(app); // fail early on a typo
	const config: WorkspaceConfig = {
		provider,
		...(Object.keys(accounts).length ? { accounts } : {}),
		model: str(values, "model") ?? (provider === FAUX_PROVIDER ? FAUX_PROVIDER : null),
		baseUrl: str(values, "base-url") ?? null,
		thinking: thinking === "off" ? null : thinking,
		workdir,
		apps,
		order: choice<Order>(values, "order", ORDERS, "stable"),
		retries: num(values, "retries", 3),
		contextBudget: num(values, "context", DEFAULT_CONTEXT_BUDGET),
		instructions: instructionsFile ? readFileSync(instructionsFile, "utf8") : (str(values, "instructions") ?? null),
	};
	// Two different bounds, and they are not the same question.
	//
	// What the model *can* take is physics: its context window, less what it may
	// emit, less what this harness spends on itself. `screenBudgetFor` reads that
	// from the model's own metadata, and nothing may exceed it.
	//
	// How much of that we *choose* to spend is policy — the hyperparameter this
	// harness exists to study. A million-token window does not mean a million-token
	// screen is the best screen: more context is not free in cost, in latency, or
	// in the model's own attention, and the whole premise here is that a bounded
	// screen forces useful choices.
	//
	// `--context` is the only knob, because the context length is the thing anyone
	// actually means ("run this at 256k") and the only figure comparable to another
	// agent's ceiling. What is left for windows falls out of it — nobody should
	// have to work out the system prompt and tool schemas by hand to ask for 64k.
	const overhead =
		estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined)) +
		estimateTokens(JSON.stringify(toolsFor(config.apps)));
	// Clamped by physics even when set by hand: asking for a screen the model
	// cannot hold is a run that dies at the first crowded turn.
	const budget = screenBudget(config, overhead);

	return bootstrapWorkspace(name, config, { budget, cwd, bare: flag(values, "bare") });
}


/**
 * The provider to use when nobody said: whichever one has a key.
 *
 * In the order they are worth reaching for, not alphabetically. Asking a person
 * to pass `--provider` before they can say hello is the kind of thing a harness
 * does and a tool does not.
 */
const PROVIDER_KEYS: [string, string][] = [
	["openrouter", "OPENROUTER_API_KEY"],
	["anthropic", "ANTHROPIC_API_KEY"],
	["openai", "OPENAI_API_KEY"],
	["google", "GEMINI_API_KEY"],
];

//: The best model each provider offers, since a person who did not pick one
//: wants the good one. `blit models <provider>` lists the rest.
const DEFAULT_MODELS: Record<string, string> = {
	openrouter: "anthropic/claude-opus-5",
	anthropic: "claude-opus-5",
	openai: "gpt-5.6-sol",
	google: "gemini-3.1-pro-preview",
};

function defaultProvider(): { provider: string; model: string } {
	for (const [provider, key] of PROVIDER_KEYS) {
		if (process.env[key]) return { provider, model: DEFAULT_MODELS[provider] as string };
	}
	// An endpoint of your own counts as a provider with a key. Without this, a
	// machine configured only with `~/.blit/providers.json` is told it has no API
	// key while `blit models` is listing one it could have used.
	for (const custom of customProviders()) {
		const model = custom.models[0]?.id;
		if (model && process.env[keyVar(custom.id)]) return { provider: custom.id, model };
	}
	throw new UsageError(
		"no API key found. Put one in ~/.blit/.env or the environment:\n" +
			PROVIDER_KEYS.map(([provider, key]) => `  ${key}=…    (${provider})`).join("\n"),
	);
}

const COMMANDS: Record<string, Command> = {
	solve: {
		summary: "one-shot: create a workspace, give it a task, run until it yields",
		usage: "blit solve --provider <id> --model <id> [--workdir dir] [--steps N] \"<task>\"",
		options: {
			provider: { type: "string" },
			model: { type: "string" },
			"base-url": { type: "string" },
			thinking: { type: "string" },
			workdir: { type: "string" },
			apps: { type: "string" },
			slack: { type: "string" },
			context: { type: "string" },
			retries: { type: "string" },
			steps: { type: "string" },
			quiet: { type: "boolean" },
		},
		async run(values, positionals) {
			const task = positionals.join(" ").trim();
			if (!task) throw new UsageError("give the task as a positional argument");
			// Sessions live under the home directory, so a benchmark task never sees
			// the harness's own state among its files wherever it is run.
			const ws = await createWorkspace(Workspace.newSessionId(), values);

			const chat = ws.windows.find((win) => win.app === "chat");
			if (!chat) throw new UsageError("this workspace has no chat window");
			// Through the store. Pushing a `user: …` line into the buffer was how this
			// worked when the buffer was the conversation; now the buffer is a
			// rendering of it, so a line written straight into it survives exactly
			// until the agent says something and the window is drawn again.
			userSays(ws, task, 0);
			chat.scroll = 0;
			ws.save();

			// Stamp the recording with what this run is, before the first step, so
			// `blit replay` can rebuild this workspace later. A no-op unless a
			// trace directory is configured.
			const cfg = ws.data.config;
			traceMeta({
				task,
				provider: cfg.provider,
				model: cfg.model,
				thinking: cfg.thinking ?? null,
				apps: cfg.apps,
				order: cfg.order,
				// Both: the setting a sweep groups by, and what it actually bought.
				contextBudget: cfg.contextBudget ?? null,
				screenBudget: ws.data.viewport.budget,
				instructions: cfg.instructions ?? null,
				workdir: cfg.workdir,
			});

			const quiet = flag(values, "quiet");
			// What the agent said is whatever the conversation has gained, which is
			// the same log the interactive front end reads. There is no channel from
			// the app to a front end, because there is nothing a channel could carry
			// that the log does not already hold.
			let lastTurn = conversation(ws).at(-1)?.id ?? "";
			const drain = (): void => {
				const turns = conversation(ws);
				const from = lastTurn ? turns.findIndex((turn) => turn.id === lastTurn) + 1 : 0;
				for (const turn of turns.slice(from)) {
					if (turn.who === "agent") console.log(`\n${turn.text}\n`);
				}
				lastTurn = turns.at(-1)?.id ?? lastTurn;
			};
			const limit = num(values, "steps", 40);

			const { steps, outcome } = await runSession(ws, {
				limit,
				onStep(report) {
					drain();
					if (quiet) return;
					for (const action of report.actions) console.log(`· ${action.name} → ${action.note}`);
				},
			});

			// One machine-readable line, always — a benchmark harness reads token
			// counts and step counts off stdout, and a run that yielded no line at
			// all (a crash, a silent exhaustion) is indistinguishable from a hang.
			const usage = ws.totalUsage();
			const peak = Math.max(0, ...ws.frames<{ promptTokens?: number }>().map((f) => f.promptTokens ?? 0));
			const result = {
					outcome,
					steps,
					input_tokens: usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0,
					output_tokens: usage?.output ?? 0,
					cache_read: usage?.cacheRead ?? 0,
					cache_write: usage?.cacheWrite ?? 0,
					cost_usd: usage?.cost.total ?? 0,
					peak_prompt_tokens: peak,
				};
				// The marker a benchmark run greps for to tell "the agent stopped"
				// from "something stopped the agent". `trials.py` still knows the old
				// spelling, because jobs recorded before the rename carry it.
				console.log(`\nBLIT_RESULT ${JSON.stringify(result)}`);
				// stdout reaches a harness through a terminal it captures by scrollback,
				// which truncates on a long or timed-out run — so also persist the result
				// to a file when asked, where it survives whatever the pane kept.
				const resultFile = process.env.BLIT_RESULT_FILE;
				if (resultFile) {
					try {
						writeFileSync(resultFile, JSON.stringify(result));
					} catch {
						// A convenience for analysis; never fail the run over it.
					}
				}
		},
	},

	list: {
		summary: "sessions here, newest first",
		usage: "blit list [--all]",
		options: { all: { type: "boolean" } },
		run(values) {
			const everywhere = flag(values, "all");
			const roots = everywhere ? Workspace.projectRoots() : [process.cwd()];
			let found = 0;
			for (const root of roots) {
				const sessions = Workspace.sessions(root);
				if (!sessions.length) continue;
				if (everywhere) console.log(`\n${root}`);
				for (const session of sessions) {
					const ws = Workspace.open(session.id, root);
					const said = conversation(ws).find((turn) => turn.who === "user")?.text;
					const when = new Date(session.at).toLocaleString();
					console.log(
						`  ${session.id.padEnd(14)} ${String(ws.data.step).padStart(3)} steps  ${when}` +
							(said ? `  ${said.replace(/\s+/g, " ").slice(0, 46)}` : ""),
					);
					found += 1;
				}
			}
			if (!found) console.log(everywhere ? "no sessions yet" : `no sessions in ${process.cwd()} — run \`blit\` to start one`);
		},
	},

	delete: {
		summary: "delete sessions here",
		usage: "blit delete <id>… | blit delete --all | blit delete --empty",
		options: { all: { type: "boolean" }, empty: { type: "boolean" } },
		run(values, positionals) {
			const here = Workspace.sessions();
			if (!here.length) {
				console.log(`no sessions in ${process.cwd()}`);
				return;
			}
			// `--empty` is the one worth having by default: a session is started by
			// every bare `blit`, so a directory collects the ones where somebody
			// looked at the screen and left. They hold nothing and are not history.
			const doomed = flag(values, "all")
				? here
				: flag(values, "empty")
					? here.filter((session) => Workspace.open(session.id).data.step === 0)
					: positionals.map((wanted) => {
							const matches = here.filter((session) => session.id === wanted || session.id.startsWith(wanted));
							const exact = matches.find((session) => session.id === wanted);
							if (!matches.length) throw new UsageError(`no session here starting with '${wanted}'`);
							if (!exact && matches.length > 1) {
								throw new UsageError(`'${wanted}' matches ${matches.map((s) => s.id).join(", ")} — say which`);
							}
							return (exact ?? matches[0]) as { id: string };
						});
			if (!doomed.length) throw new UsageError("say which — an id, or --all, or --empty");
			for (const session of doomed) {
				Workspace.remove(session.id);
				console.log(`deleted ${session.id}`);
			}
		},
	},

	render: {
		summary: "print the exact prompt the model would see this turn",
		usage: "blit render <workspace> [--system]",
		options: { system: { type: "boolean" } },
		run(values, positionals) {
			const ws = requireWorkspace(positionals);
			if (flag(values, "system")) {
				const prompt = systemPrompt(ws.data.config.apps, ws.data.config.instructions ?? undefined);
				console.log(prompt);
				console.error(`\n[system prompt ~${estimateTokens(prompt)} tok, ${toolsFor(ws.data.config.apps).length} tools]`);
				return;
			}
			const text = renderWorkspace(ws);
			console.log(text);
			console.error(`[~${estimateTokens(text)} tok]`);
		},
	},

	set: {
		summary: "change a workspace's rendering knobs",
		usage: "blit set <workspace> [--order stable|spatial] [--context N]",
		options: { order: { type: "string" }, context: { type: "string" } },
		run(values, positionals) {
			const ws = requireWorkspace(positionals);
			const config = ws.data.config;
			if (values.order) config.order = choice<Order>(values, "order", ORDERS, "stable");
			if (values.context) {
				const overhead =
					estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined)) +
					estimateTokens(JSON.stringify(toolsFor(config.apps)));
				config.contextBudget = num(values, "context", DEFAULT_CONTEXT_BUDGET);
				ws.data.viewport.budget = screenBudget(config, overhead);
			}
			ws.save();
			console.log(`order=${config.order} ${budgetLine(ws)}`);
		},
	},

	trace: {
		summary: "render the trajectory as an animated window manager (HTML)",
		usage: "blit trace <workspace> [--out trace.html] [--open]",
		options: { out: { type: "string" }, open: { type: "boolean" } },
		run(values, positionals) {
			const ws = requireWorkspace(positionals);
			const frames = ws.frames<Frame>();
			if (!frames.length) throw new WorkspaceError(`workspace '${ws.name}' has no recorded steps yet`);
			// Close with where the workspace actually ended up, so the last actions
			// are visible as an outcome and not just as a caption.
			const final: Frame = {
				...captureFrame(ws, ws.data.step + 1),
				thinking: "",
				text: "",
				actions: [],
				damaged: [],
				reusablePrefixTokens: 0,
				reusablePrefixShare: 0,
				promptTokens: estimateTokens(renderWorkspace(ws)),
				systemTokens: estimateTokens(systemPrompt(ws.data.config.apps, ws.data.config.instructions ?? undefined)),
			};
			const out = resolve(str(values, "out") ?? `${ws.name}-trace.html`);
			writeFileSync(out, renderTraceHtml({ name: ws.name, config: ws.data.config }, [...frames, final]));
			console.log(`wrote ${out} (${frames.length + 1} frames)`);
			if (flag(values, "open")) spawnSync("open", [out]);
		},
	},

	replay: {
		summary: "re-run a recorded trajectory offline and diff it against the recording",
		// --workdir at the *recorded* path is what makes a replay byte-exact: the
		// screen and the agent's own commands both name the directory, and no
		// amount of translating a different path recovers an elided one.
		usage: "blit replay <trace-dir> (--from <pristine-dir> | --workdir <dir>) [--out dir] [--steps N]",
		options: {
			from: { type: "string" },
			workdir: { type: "string" },
			out: { type: "string" },
			steps: { type: "string" },
		},
		async run(values, positionals) {
			const dir = positionals[0];
			if (!dir) throw new UsageError("missing <trace-dir> argument (the directory holding meta.json)");
			const report = await replayTrace({
				dir: resolve(dir),
				...(str(values, "from") ? { from: resolve(str(values, "from") as string) } : {}),
				...(str(values, "workdir") ? { workdir: resolve(str(values, "workdir") as string) } : {}),
				...(str(values, "out") ? { out: resolve(str(values, "out") as string) } : {}),
				...(str(values, "steps") ? { steps: num(values, "steps", 0) } : {}),
				onStep(result) {
					const label = result.unchecked
						? "· not in the recording"
						: result.identical
							? "✓ identical"
							: `✗ diverged at line ${result.line} (${(result.sharedShare * 100).toFixed(1)}% shared)`;
					console.log(`  step ${String(result.step).padStart(3)}  ${label}  ${result.actions.join(" ")}`);
				},
			});
			const diverged = report.steps.filter((s) => !s.identical && !s.unchecked).length;
			console.log(`\nrecording ${report.dir}`);
			console.log(`  recorded by ${report.meta.commit ?? "(unknown commit)"} on ${report.meta.started}`);
			console.log(`  workdir ${report.workdir}`);
			console.log(`  replay  ${report.out}`);
			console.log(
				diverged === 0
					? `\n${report.steps.length} step(s) reproduced exactly (${report.outcome})`
					: `\n${diverged} of ${report.steps.length} step(s) diverged, first at step ${report.firstDivergence} (${report.outcome})` +
							`\n  diff -ru ${join(report.dir, "steps")} ${join(report.out, "steps")}`,
			);
			if (diverged > 0) process.exitCode = 1;
		},
	},

	watch: {
		summary: "replay recorded runs as the window manager, step by step, in a browser",
		usage: "blit watch <trajectory-dir> [--out FILE] [--open]  |  blit watch --all <jobs-dir> [--out DIR]",
		options: { out: { type: "string" }, open: { type: "boolean" }, all: { type: "boolean" } },
		run(values, positionals) {
			const target = positionals[0];
			if (!target) throw new UsageError("missing <trajectory-dir> (or --all <jobs-dir>)");

			if (flag(values, "all")) {
				// A whole tree of runs: one page each, plus an index over them. Written
				// as files rather than served, because these are read long after the
				// containers that produced them are gone.
				const out = resolve(str(values, "out") ?? "watch");
				mkdirSync(out, { recursive: true });
				const rows: IndexRow[] = [];
				for (const found of findRuns(resolve(target))) {
					const agent = ["viewport", "claude-code", "pi", "codex"].find((a) => found.job.endsWith(a)) ?? "viewport";
					const run = readRun(found.dir, { agent, job: found.job, trial: found.trial });
					if (!run.steps.length) continue;
					const name = `${found.job}__${found.trial}.html`;
					writeFileSync(join(out, name), renderRunHtml(run, "index.html"));
					const verdict = verdictOf(found.dir);
					rows.push({
						href: name,
						task: run.task,
						agent,
						job: found.job,
						trial: found.trial,
						steps: run.steps.length,
						cost: run.totalCost,
						verdict,
						peak: Math.max(0, ...run.steps.map((s) => s.screenTokens)),
					});
				}
				const index = join(out, "index.html");
				writeFileSync(index, renderIndexHtml(rows));
				console.log(`wrote ${rows.length} run page(s) → ${index}`);
				if (flag(values, "open")) spawnSync("open", [index]);
				return;
			}

			const dir = resolve(target);
			const run = readRun(dir);
			if (!run.steps.length) throw new WorkspaceError(`no recorded steps under ${dir}`);
			const out = resolve(str(values, "out") ?? "watch.html");
			writeFileSync(out, renderRunHtml(run));
			console.log(`wrote ${out} (${run.steps.length} steps)`);
			if (flag(values, "open")) spawnSync("open", [out]);
		},
	},

	budget: {
		summary: "what each window costs this turn, and what a message list would have cost",
		usage: "blit budget <workspace>",
		run(_values, positionals) {
			const ws = requireWorkspace(positionals);
			const report = costs(ws);
			console.log("window   app       state       budget  buffered  on-screen  whole buffer");
			for (const row of report.rows) {
				console.log(
					`${row.id.padEnd(8)} ${row.app.padEnd(9)} ${(row.visible ? "visible" : "off-screen").padEnd(11)} ` +
						`${String(row.budget).padStart(6)}  ${String(row.buffered).padStart(8)}  ` +
						`${String(row.tokens).padStart(9)}  ${String(row.bufferTokens).padStart(12)}`,
				);
			}
			// The workspace is only half the prompt. The other half — the system
			// prompt and every tool schema — is paid on every request and belongs on
			// the same statement, or it grows without anyone noticing.
			const sys = estimateTokens(systemPrompt(ws.data.config.apps, ws.data.config.instructions ?? undefined));
			const tools = toolsFor(ws.data.config.apps);
			const schemas = estimateTokens(JSON.stringify(tools));
			console.log(
				`\nprompt this turn: ~${report.rendered} tok workspace + ~${sys} tok system + ` +
					`~${schemas} tok schemas (${tools.length} tools) = ~${report.rendered + sys + schemas}`,
			);
			console.log(`fixed overhead, paid every request: ~${sys + schemas} tok`);
			// A lower bound on the message-list equivalent: it would also carry every
			// tool call, every result and every assistant turn, not just the buffers.
			console.log(`all buffers in full (lower bound for a message list): ~${report.ifUnbounded} tok`);
			const total = ws.totalUsage();
			if (total) {
				console.log(
					`billed so far: in=${total.input + total.cacheRead + total.cacheWrite} out=${total.output} ` +
						`$${total.cost.total.toFixed(5)} over ${ws.data.step} step(s)`,
				);
			}
		},
	},

	windows: {
		summary: "list the windows, in the order they are painted",
		usage: "blit windows <workspace>",
		run(_values, positionals) {
			const ws = requireWorkspace(positionals);
			ws.allocateBudgets();
			// In paint order, because that is the order the model reads them in and
			// the only order that explains a cache number.
			const painted = paintOrder(ws, composited(ws), ws.data.config.order ?? "stable");
			painted.forEach((win, index) => {
				const view = slice(win);
				const marks = [
					win.locked ? "locked" : "",
					win.collapsed ? "stood down" : "",
					ws.data.focus === win.id ? "focus" : "",
				].filter(Boolean);
				console.log(
					`#${String(index + 1).padStart(2)} ${win.id.padEnd(5)} ${win.app.padEnd(8)} ` +
						`${(win.title || "-").padEnd(24)} ~${String(view.cost).padStart(4)}/${String(win.budget).padEnd(5)} tok ` +
						`ln ${view.from}-${view.to}/${view.total}${marks.length ? ` [${marks.join(", ")}]` : ""}`,
				);
			});
			const { budget: screen } = ws.data.viewport;
			console.log(
				`\nscreen: ${painted.length} window(s) in ~${screen} tok` +
					`${ws.locked.length ? `; locked: ${ws.locked.map((w) => w.id).join(", ")}` : ""}`,
			);
		},
	},


	wm: {
		summary: "run any window-manager action by hand (focus, close, resize, ...)",
		usage: 'blit wm <workspace> <action> \'{"window": "w3", "rows": 30}\'',
		async run(_values, positionals) {
			const ws = requireWorkspace(positionals);
			const action = positionals[1];
			if (!action) throw new UsageError(
					`missing <action> (one of: ${toolsFor(ws.data.config.apps)
						.map((tool) => tool.name)
						.join(", ")})`,
				);
			const raw = positionals.slice(2).join(" ") || "{}";
			let args: Record<string, unknown>;
			try {
				args = JSON.parse(raw) as Record<string, unknown>;
			} catch (error) {
				throw new UsageError(`arguments must be JSON: ${raw} (${String(error)})`);
			}
			const result = await applyAction(ws, { type: "toolCall", id: "manual", name: action, arguments: args }, ctxOf(ws));
			ws.save();
			console.log(result.note);
		},
	},

	script: {
		summary: "queue one scripted turn for the offline `faux` provider",
		usage: "blit script <workspace> '<think:/text:/action: lines>'",
		options: { text: { type: "string" }, file: { type: "string" } },
		run(values, positionals) {
			const ws = requireWorkspace(positionals);
			ws.pushScript(readText(values, positionals.slice(1).join(" ") || undefined));
			console.log("queued 1 scripted turn");
		},
	},

	models: {
		summary: "list the providers and models pi offers",
		usage: "blit models [provider] [--check] [--stale]",
		options: { check: { type: "boolean" }, stale: { type: "boolean" } },
		async run(values, positionals) {
			const models = allModels();
			// Asking what there is is the one moment worth a round trip: pi's catalog
			// is generated into a build, so without this the answer is as fresh as
			// the pinned dependency. `--stale` is for a machine with no network, or
			// for reading the bundled list on purpose.
			if (!flag(values, "stale")) {
				for (const [id, error] of await refreshCatalog(models)) {
					// Said, not swallowed: a list quietly falling back to what it had
					// looks exactly like a list that is right.
					console.error(`${id}: could not refresh — ${error.message}`);
				}
			}
			const providerId = positionals[0];
			if (providerId === FAUX_PROVIDER) {
				console.log(
					`${FAUX_PROVIDER} (offline) — one model, '${FAUX_PROVIDER}'. Apps run for real; the model's turns are\n` +
						"queued with `blit script`, using `think:` / `text:` / `action: <tool> <json>` lines.",
				);
				return;
			}
			if (providerId) {
				const provider = models.getProvider(providerId);
				if (!provider) throw new ModelError(`unknown provider '${providerId}'`);
				const list = [...models.getModels(providerId)].sort((a, b) => a.id.localeCompare(b.id));
				console.log(`${provider.name} (${provider.id}) — ${list.length} models`);
				for (const model of list) {
					const tags = [`ctx=${model.contextWindow}`];
					if (model.reasoning) tags.push("reasoning");
					console.log(`  ${model.id.padEnd(40)} ${tags.join(" ")}`);
				}
				return;
			}
			const providers = [...models.getProviders()].sort((a, b) => a.id.localeCompare(b.id));
			const configured = new Map<string, string>();
			if (flag(values, "check")) {
				await Promise.all(
					providers.map(async (provider) => {
						try {
							const auth = await models.checkAuth(provider.id);
							if (auth) configured.set(provider.id, auth.source ?? auth.type);
						} catch {
							// A broken provider is simply not marked as configured.
						}
					}),
				);
			}
			for (const provider of providers) {
				const source = configured.get(provider.id);
				console.log(
					`${provider.id.padEnd(16)} ${String([...models.getModels(provider.id)].length).padStart(4)} models` +
						(source ? `  [configured: ${source}]` : ""),
				);
			}
			console.log(`${FAUX_PROVIDER.padEnd(16)}    1 models  [offline, always available]`);
		},
	},
};

// -- entry point --------------------------------------------------------------

/**
 * Two audiences, said out loud.
 *
 * This is a coding agent and a harness for measuring one, and the commands for
 * each have nothing to do with each other. A flat list put `blit "fix the
 * build"` beside `blit wm <session> close w4` as though somebody might want
 * both in the same minute.
 */
const GROUPS: [string, string[]][] = [
	// Sessions here do not die of a full context, so a project tends to have one
	// and keeping it is the whole of session management. These exist for the
	// times that is not true, which is why they are not the first thing listed.
	["sessions and models", ["list", "delete", "models"]],
	["running it in batch", ["solve"]],
	["looking inside", ["render", "windows", "budget", "wm", "set", "script"]],
	["what a run left behind", ["trace", "watch", "replay"]],
];

/**
 * The flags `blit` itself takes — one table, read by both the parser and `--help`.
 *
 * They were two lists, and the second one did not exist: `--context` has been
 * the most interesting knob in the whole harness since the day it was added and
 * a person running `blit --help` had no way to learn it was there.
 */
const HERE_FLAGS: { name: string; type: "string" | "boolean"; form: string; help: string }[] = [
	{ name: "new", type: "boolean", form: "--new", help: "start a fresh session instead of carrying on" },
	{ name: "resume", type: "string", form: "--resume [id]", help: "carry on an older session; bare, it lists them" },
	{
		name: "context",
		type: "string",
		form: "--context N",
		help: `how much context to render into — 32k, 256k, 1M (default ${human(DEFAULT_CONTEXT_BUDGET)})`,
	},
	{ name: "model", type: "string", form: "--model <id>", help: "the model, as its provider names it" },
	{ name: "provider", type: "string", form: "--provider <id>", help: "anthropic, openai, openrouter, google, faux" },
	{ name: "base-url", type: "string", form: "--base-url <url>", help: "point a provider somewhere else" },
	{ name: "thinking", type: "string", form: "--thinking <level>", help: "off, low, medium, high" },
	{ name: "steps", type: "string", form: "--steps N", help: "give up after N steps in one turn" },
	{ name: "verbose", type: "boolean", form: "--verbose", help: "print every action the agent takes" },
	{ name: "quiet", type: "boolean", form: "--quiet", help: "say nothing but the replies" },
	{ name: "plain", type: "boolean", form: "--plain", help: "no TUI: a line-based conversation, for pipes and tests" },
	// `createWorkspace` has always read this; only `solve` declared it, so the
	// experimental control the README describes could be set in batch and not by
	// anyone actually sitting in front of the thing.
	{ name: "apps", type: "string", form: "--apps a,b,c", help: "which apps this session may open (default: all but chat services)" },
	{ name: "slack", type: "string", form: "--slack <name>", help: "which Slack account this session speaks as; its token is BLIT_KEY_SLACK_<NAME>" },
];

function help(): void {
	console.log("blit — an agent whose context is a screen of windows, not a message list\n");
	console.log("  blit                       carry on here, or start if there is nothing to carry on");
	console.log("  blit \"fix the build\"       ...starting with that");
	const flagWidth = Math.max(...HERE_FLAGS.map((flag) => flag.form.length));
	console.log("\noptions");
	for (const flag of HERE_FLAGS) console.log(`  ${flag.form.padEnd(flagWidth)}  ${flag.help}`);
	const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
	for (const [group, names] of GROUPS) {
		console.log(`\n${group}`);
		for (const name of names) {
			const command = COMMANDS[name];
			if (command) console.log(`  ${name.padEnd(width)}  ${command.summary}`);
		}
	}
	console.log("\nrun `blit <command> --help` for usage");
}

/**
 * `blit` in a directory: talk to an agent about what is in it.
 *
 * Anything that is not a subcommand is the first thing to say, so
 * `blit "why does this test fail"` works the way it reads.
 */
async function here(argv: string[]): Promise<void> {
	const { values, positionals } = parseArgs({
		args: argv,
		// From the same table `--help` prints, so a flag cannot exist without being
		// documented. `--resume` is a string so `--resume <id>` works; bare, it
		// lists, because `strict: false` lets it arrive with no value.
		options: Object.fromEntries(HERE_FLAGS.map((flag) => [flag.name, { type: flag.type }])) as ParseArgsConfig["options"],
		allowPositionals: true,
		strict: false,
	});
	const workdir = process.cwd();

	// Carry on where you were, unless asked for a new one. A project is usually
	// one piece of work over several sittings, so the last session here is nearly
	// always the one meant — and when it is not, `--new` says so and costs
	// nothing, because the old one stays in `blit list` either way.
	const askedToResume = argv.includes("--resume");
	const wanted = askedToResume ? (str(values, "resume") ?? "") : undefined;
	const here = Workspace.sessions(workdir);
	let resuming: string | undefined;
	if (wanted !== undefined) {
		if (!wanted) {
			// `--resume` with nothing after it means "let me choose", which on a
			// terminal is a list you move through — not a printout and an id to
			// retype. `blit list` is the printout, for scripts and for `--all`.
			if (!here.length) throw new UsageError(`no sessions in ${workdir} — run \`blit\` to start one`);
			const first = (id: string) =>
				conversation(Workspace.open(id, workdir))
					.find((turn) => turn.who === "user")
					?.text.replace(/\s+/g, " ")
					.slice(0, 48) ?? "";
			const picked =
				process.stdout.isTTY && process.stdin.isTTY
					? await pickSession(here, first)
					: here[0]?.id;
			if (!picked) return;
			resuming = picked;
		} else {
			const matches = here.filter((session) => session.id === wanted || session.id.startsWith(wanted));
			const exact = matches.find((session) => session.id === wanted);
			if (!matches.length) throw new UsageError(`no session here starting with '${wanted}' — \`blit list\` shows them`);
			// An ambiguous prefix is a question, not a coin toss: picking the newest
			// silently is how somebody resumes the wrong conversation and only
			// notices three messages in.
			if (!exact && matches.length > 1) {
				throw new UsageError(`'${wanted}' matches ${matches.map((session) => session.id).join(", ")} — say which`);
			}
			resuming = (exact ?? matches[0])!.id;
		}
	} else if (!flag(values, "new")) {
		resuming = here[0]?.id;
	}

	let ws: Workspace;
	if (resuming) {
		ws = Workspace.open(resuming, workdir);
		if (str(values, "context")) setContext(ws, num(values, "context", DEFAULT_CONTEXT_BUDGET));
	} else {
		const fallback = str(values, "provider")
			? { provider: str(values, "provider") as string, model: "" }
			: defaultProvider();
		ws = await createWorkspace(Workspace.newSessionId(), {
			...values,
			provider: str(values, "provider") ?? fallback.provider,
			model: str(values, "model") ?? (fallback.model || undefined),
			workdir,
		} as Values);
	}
	const options = {
		maxSteps: num(values, "steps", 30),
		// Off by default: what it is doing goes on one live line above the editor,
		// and `/journal` has the whole record. `--verbose` puts every action into
		// the transcript as well, which is for debugging the harness rather than
		// for using it.
		verbose: flag(values, "verbose"),
		opening: positionals.join(" ").trim() || undefined,
		resumed: Boolean(resuming),
	};
	// The TUI needs a terminal to pin an editor to. Piped input — a script, a
	// test, someone's shell heredoc — gets the line-at-a-time front end, which
	// produces the same transcript without one.
	if (process.stdout.isTTY && process.stdin.isTTY && !flag(values, "plain")) await runTui(ws, options);
	else await converse(ws, options);
}

/** Fail with a usage message from an expression position. */
function die(message: string): never {
	throw new UsageError(message);
}

/** Re-derive the screen budget from a context size, on a session already made. */
function setContext(ws: Workspace, contextBudget: number): void {
	const config = ws.data.config;
	const overhead =
		estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined)) +
		estimateTokens(JSON.stringify(toolsFor(config.apps)));
	config.contextBudget = contextBudget;
	ws.data.viewport.budget = screenBudget(config, overhead);
	ws.save();
}

async function main(): Promise<void> {
	const argv = process.argv.slice(2);
	const name = argv[0];
	if (name === "--help" || name === "-h" || name === "help") {
		help();
		return;
	}
	// No subcommand, or a first word that is not one: this is somebody who wants
	// to talk to an agent about the directory they are standing in, and every
	// question a harness would ask first — which workspace, which provider, which
	// model, which working directory — has a reasonable answer already.
	if (!name || !COMMANDS[name]) {
		loadEnv();
		await here(argv);
		return;
	}
	const command = COMMANDS[name];
	if (!command) {
		console.error(`unknown command '${name}'\n`);
		help();
		process.exitCode = 2;
		return;
	}
	if (argv.includes("--help") || argv.includes("-h")) {
		console.log(command.usage);
		return;
	}
	// Everything after a bare `--` is text, never flags. A task instruction is
	// prose — markdown, often — and one that opens with a bullet made the parser
	// reject it as an unknown option, killing the run before its first step. Node
	// keeps the `--` in the positionals, so drop it back out.
	const { values, positionals } = parseArgs({
		args: argv.slice(1),
		options: command.options ?? {},
		allowPositionals: true,
	});
	const literal = positionals.indexOf("--");
	if (literal >= 0) positionals.splice(literal, 1);
	loadEnv();
	await command.run(values as Values, positionals);
}

try {
	await main();
} catch (error) {
	if (error instanceof UsageError) {
		console.error(`usage: ${error.message}`);
		process.exitCode = 2;
	} else if (error instanceof WorkspaceError || error instanceof ModelError) {
		console.error(`error: ${error.message}`);
		process.exitCode = 1;
	} else {
		console.error(`error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
		process.exitCode = 1;
	}
}
