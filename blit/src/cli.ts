#!/usr/bin/env node
/** viewport — an agent loop shaped like a scrollable tiling window manager.
 *
 *     viewport new <ws> --provider anthropic --model claude-sonnet-4-5
 *     viewport say <ws> "find out why the build is slow"
 *     viewport run <ws> --steps 20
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
import { loadEnv } from "./env.ts";
import { runSession, step, type StepReport } from "./loop.ts";
import { allModels, FAUX_PROVIDER, ModelError, resolveTarget, screenBudgetFor } from "./models.ts";
import { systemPrompt } from "./prompt.ts";
import { costs, estimateTokens, renderWorkspace, slice, stall, STALL_STOP } from "./render.ts";
import { conversation } from "./apps/chat.ts";
import { converse } from "./chat.ts";
import { runTui } from "./tui.ts";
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
	if (report.idle) console.log("  (no actions — the agent yielded without calling `done`)");
	if (report.finished) console.log("  status: done");
}

// -- commands -----------------------------------------------------------------

/** Create a workspace and open the windows a session cannot start without. */
async function createWorkspace(name: string, values: Values, cwd?: string): Promise<Workspace> {
	const provider = str(values, "provider");
	if (!provider) throw new UsageError("--provider is required (`viewport models` lists what pi ships)");
	const workdir = resolve(str(values, "workdir") ?? process.cwd());
	if (!existsSync(workdir)) mkdirSync(workdir, { recursive: true });
	const instructionsFile = str(values, "instructions-file");
	const thinking = choice(values, "thinking", THINKING_LEVELS, "off");
	const apps = (str(values, "apps") ?? DEFAULT_APPS.join(",")).split(",").map((a) => a.trim()).filter(Boolean);
	for (const app of apps) getApp(app); // fail early on a typo
	const config: WorkspaceConfig = {
		provider,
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
	const policy = screenFromContext(config.contextBudget ?? DEFAULT_CONTEXT_BUDGET, overhead);
	// The policy is clamped by physics even when set by hand: asking for a screen
	// the model cannot hold is a run that dies at the first crowded turn.
	const affordable = screenBudgetFor(config, overhead);
	const budget = affordable ? Math.min(policy, affordable) : policy;

	return bootstrapWorkspace(name, config, { budget, cwd, bare: flag(values, "bare") });
}

/**
 * The workspace for a directory, so a person does not have to name one.
 *
 * A coding agent is run *in a project*, and the project is the session: leaving
 * and coming back should find the same windows. The name is the directory's own
 * name plus a hash of its full path, because two checkouts of the same repo are
 * two sessions and `api` in one tree is not `api` in another.
 */
function workspaceForDir(dir: string): string {
	const full = resolve(dir);
	const hash = createHash("sha1").update(full).digest("hex").slice(0, 6);
	const leaf = basename(full).replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";
	return `${leaf}-${hash}`;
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
//: wants the good one. `viewport models <provider>` lists the rest.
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
	throw new UsageError(
		"no API key found. Put one in ~/.viewport/.env or the environment:\n" +
			PROVIDER_KEYS.map(([provider, key]) => `  ${key}=…    (${provider})`).join("\n"),
	);
}

const COMMANDS: Record<string, Command> = {
	chat: {
		summary: "talk to the agent (creates the workspace if it does not exist)",
		usage: "viewport chat <workspace> [--provider <id> --model <id> --workdir <dir>] [--verbose]",
		options: {
			provider: { type: "string" },
			model: { type: "string" },
			"base-url": { type: "string" },
			thinking: { type: "string" },
			workdir: { type: "string" },
			apps: { type: "string" },
			context: { type: "string" },
			steps: { type: "string" },
			verbose: { type: "boolean" },
		},
		async run(values, positionals) {
			const name = positionals[0];
			if (!name) throw new UsageError("missing <workspace> argument");
			const ws = existsSync(join(Workspace.baseDir(), name, "workspace.json"))
				? Workspace.open(name)
				: await createWorkspace(name, values);
			await converse(ws, { maxSteps: num(values, "steps", 30), verbose: flag(values, "verbose") });
		},
	},

	solve: {
		summary: "one-shot: create a workspace, give it a task, run until it yields",
		usage: "viewport solve --provider <id> --model <id> [--workdir dir] [--steps N] \"<task>\"",
		options: {
			provider: { type: "string" },
			model: { type: "string" },
			"base-url": { type: "string" },
			thinking: { type: "string" },
			workdir: { type: "string" },
			apps: { type: "string" },
			context: { type: "string" },
			retries: { type: "string" },
			steps: { type: "string" },
			quiet: { type: "boolean" },
		},
		async run(values, positionals) {
			const task = positionals.join(" ").trim();
			if (!task) throw new UsageError("give the task as a positional argument");
			// The workspace lives outside the working directory, so a benchmark task
			// never sees the harness's own state among its files.
			const home = join(tmpdir(), `viewport-solve-${process.pid}`);
			mkdirSync(home, { recursive: true });
			const ws = await createWorkspace("solve", values, home);

			const chat = ws.windows.find((win) => win.app === "chat");
			if (!chat) throw new UsageError("this workspace has no chat window");
			push(chat, `user: ${task}`);
			chat.scroll = 0;
			ws.save();

			// Stamp the recording with what this run is, before the first step, so
			// `viewport replay` can rebuild this workspace later. A no-op unless a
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
			// What the agent said is whatever the chat window has gained, which is
			// the same thing the interactive front end reads. There is no channel
			// from the app to a front end, because there is nothing a channel could
			// carry that the window does not already hold.
			const chatWindow = ws.windows.find((win) => win.app === "chat");
			let lastTurn = chatWindow ? (conversation(chatWindow).at(-1)?.id ?? "") : "";
			const drain = (): void => {
				if (!chatWindow) return;
				const turns = conversation(chatWindow);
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
				console.log(`\nVIEWPORT_RESULT ${JSON.stringify(result)}`);
				// stdout reaches a harness through a terminal it captures by scrollback,
				// which truncates on a long or timed-out run — so also persist the result
				// to a file when asked, where it survives whatever the pane kept.
				const resultFile = process.env.VIEWPORT_RESULT_FILE;
				if (resultFile) {
					try {
						writeFileSync(resultFile, JSON.stringify(result));
					} catch {
						// A convenience for analysis; never fail the run over it.
					}
				}
		},
	},

	new: {
		summary: "create a workspace",
		usage: "viewport new <workspace> --provider <id> --model <id> [options]",
		options: {
			provider: { type: "string" },
			model: { type: "string" },
			"base-url": { type: "string" },
			thinking: { type: "string" },
			workdir: { type: "string" },
			order: { type: "string" },
			context: { type: "string" },
			retries: { type: "string" },
			apps: { type: "string" },
			instructions: { type: "string" },
			"instructions-file": { type: "string" },
			bare: { type: "boolean" },
		},
		async run(values, positionals) {
			const name = positionals[0];
			if (!name) throw new UsageError("missing <workspace> argument");
			const created = await createWorkspace(name, values);
			console.log(`created workspace '${name}' at ${created.root}`);
			console.log(
				`  provider=${created.data.config.provider} model=${created.data.config.model ?? "(none)"}`,
			);
			// Both numbers, always: the setting asked for and what it left the
			// windows. Printing only one is how they get confused for each other.
			console.log(`  ${budgetLine(created)}`);
			console.log(`  apps=${created.data.config.apps.join(", ")}`);
			console.log(`  workdir=${created.data.config.workdir}`);
			console.log(`next: viewport chat ${name}`);
		},
	},


	list: {
		summary: "list workspaces",
		usage: "viewport list",
		run() {
			const all = Workspace.listAll();
			if (!all.length) {
				console.log(`no workspaces under ${Workspace.baseDir()}`);
				return;
			}
			for (const ws of all) {
				const { step: n, windows, finished } = ws.data;
				console.log(
					`${ws.name.padEnd(20)} step=${n} windows=${windows.length} ${finished ? "done" : "open"} ` +
						`(${ws.data.config.provider}/${ws.data.config.model ?? "-"})`,
				);
			}
		},
	},

	say: {
		summary: "post a user message into the chat window",
		usage: 'viewport say <workspace> "<text>"',
		options: { text: { type: "string" }, file: { type: "string" } },
		async run(values, positionals) {
			const ws = requireWorkspace(positionals);
			const text = readText(values, positionals.slice(1).join(" ") || undefined);
			const win = await chatWindow(ws);
			push(win, `user: ${text.trim()}`);
			win.scroll = 0;
			ws.data.finished = false;
			ws.save();
			console.log(`posted to ${win.id} (chat)`);
		},
	},

	step: {
		summary: "one turn: render the workspace, infer, apply the actions",
		usage: "viewport step <workspace> [--verbose]",
		options: { verbose: { type: "boolean" }, json: { type: "boolean" } },
		async run(values, positionals) {
			const ws = requireWorkspace(positionals);
			const report = await step(ws);
			if (flag(values, "json")) console.log(JSON.stringify(report, null, 2));
			else printStep(report, flag(values, "verbose"));
		},
	},

	run: {
		summary: "step until the agent calls `done` (or the step budget runs out)",
		usage: "viewport run <workspace> [--steps 20] [--verbose]",
		options: { steps: { type: "string" }, verbose: { type: "boolean" } },
		async run(values, positionals) {
			const ws = requireWorkspace(positionals);
			const limit = num(values, "steps", 20);
			for (let i = 0; i < limit; i += 1) {
				const report = await step(ws);
				printStep(report, flag(values, "verbose"));
				if (report.finished || report.idle) return;
			}
			console.log(`stopped after ${limit} step(s) without \`done\``);
		},
	},

	render: {
		summary: "print the exact prompt the model would see this turn",
		usage: "viewport render <workspace> [--system]",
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
		usage: "viewport set <workspace> [--order stable|spatial] [--context N]",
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
				const affordable = screenBudgetFor(config, overhead);
				const policy = screenFromContext(config.contextBudget, overhead);
				ws.data.viewport.budget = affordable ? Math.min(policy, affordable) : policy;
			}
			ws.save();
			console.log(`order=${config.order} ${budgetLine(ws)}`);
		},
	},

	trace: {
		summary: "render the trajectory as an animated window manager (HTML)",
		usage: "viewport trace <workspace> [--out trace.html] [--open]",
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
		usage: "viewport replay <trace-dir> (--from <pristine-dir> | --workdir <dir>) [--out dir] [--steps N]",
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
		usage: "viewport watch <trajectory-dir> [--out FILE] [--open]  |  viewport watch --all <jobs-dir> [--out DIR]",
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
		usage: "viewport budget <workspace>",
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
		summary: "list the windows on the strip",
		usage: "viewport windows <workspace>",
		run(_values, positionals) {
			const ws = requireWorkspace(positionals);
			const onScreen = new Set(ws.onScreen().map((w) => w.id));
			ws.windows.forEach((win) => {
				const view = slice(win);
				const marks = [
					win.dock ? "always rendered" : onScreen.has(win.id) ? "on-screen" : "off-screen",
					win.pinned ? "pinned" : "",
					ws.data.focus === win.id ? "focus" : "",
				].filter(Boolean);
				const place = win.dock ? "dock" : `#${String(ws.sequence.findIndex((w) => w.id === win.id) + 1).padStart(2)}`;
				console.log(
					`${place.padEnd(4)} ${win.id.padEnd(5)} ${win.app.padEnd(8)} ` +
						`${(win.title || "-").padEnd(24)} ~${String(view.cost).padStart(4)}/${String(win.budget).padEnd(5)} tok ` +
						`ln ${view.from}-${view.to}/${view.total} [${marks.join(", ")}]`,
				);
			});
			const { budget: screen } = ws.data.viewport;
			console.log(
				`\nscreen: ${ws.onScreen().length} of ${ws.sequence.length} window(s) in ~${screen} tok` +
					`${ws.docked.length ? `; docked: ${ws.docked.map((w) => w.id).join(", ")}` : ""}`,
			);
		},
	},

	open: {
		summary: "open a window by hand",
		usage: "viewport open <workspace> <app> [arg] [--tokens N]",
		options: { tokens: { type: "string" } },
		async run(values, positionals) {
			const ws = requireWorkspace(positionals);
			const app = positionals[1];
			if (!app) throw new UsageError(`missing <app> (available: ${ALL_APPS.join(", ")})`);
			const win = await openWindow(ws, app, positionals.slice(2).join(" ") || undefined, ctxOf(ws), {
				tokens: values.tokens ? num(values, "tokens", 0) : undefined,
			});
			ws.save();
			console.log(`opened ${win.id} ${app}${win.title ? ` (${win.title})` : ""}`);
		},
	},

	type: {
		summary: "type into a window by hand",
		usage: 'viewport type <workspace> <window> "<input>"',
		options: { text: { type: "string" }, file: { type: "string" } },
		async run(values, positionals) {
			const ws = requireWorkspace(positionals);
			const id = positionals[1];
			if (!id) throw new UsageError("missing <window> argument");
			const input = readText(values, positionals.slice(2).join(" ") || undefined);
			const win = ws.find(id);
			const app = getApp(win.app);
			if (!app.input) {
				throw new UsageError(`${win.app} takes tool calls, not typed input — use \`viewport wm ${ws.name} <tool>\``);
			}
			const note = await app.input(input, win, ctxOf(ws));
			ws.save();
			console.log(note);
		},
	},

	wm: {
		summary: "run any window-manager action by hand (focus, close, resize, ...)",
		usage: 'viewport wm <workspace> <action> \'{"window": "w3", "rows": 30}\'',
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
		usage: "viewport script <workspace> '<think:/text:/action: lines>'",
		options: { text: { type: "string" }, file: { type: "string" } },
		run(values, positionals) {
			const ws = requireWorkspace(positionals);
			ws.pushScript(readText(values, positionals.slice(1).join(" ") || undefined));
			console.log("queued 1 scripted turn");
		},
	},

	models: {
		summary: "list the providers and models pi offers",
		usage: "viewport models [provider] [--check]",
		options: { check: { type: "boolean" } },
		async run(values, positionals) {
			const models = allModels();
			const providerId = positionals[0];
			if (providerId === FAUX_PROVIDER) {
				console.log(
					`${FAUX_PROVIDER} (offline) — one model, '${FAUX_PROVIDER}'. Apps run for real; the model's turns are\n` +
						"queued with `viewport script`, using `think:` / `text:` / `action: <tool> <json>` lines.",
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

function help(): void {
	console.log("viewport — an agent loop shaped like a scrollable tiling window manager\n");
	const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
	for (const [name, command] of Object.entries(COMMANDS)) {
		console.log(`  ${name.padEnd(width)}  ${command.summary}`);
	}
	console.log("\nrun `viewport <command> --help` for usage");
}

/**
 * `viewport` in a directory: talk to an agent about what is in it.
 *
 * Anything that is not a subcommand is the first thing to say, so
 * `viewport "why does this test fail"` works the way it reads.
 */
async function here(argv: string[]): Promise<void> {
	const { values, positionals } = parseArgs({
		args: argv,
		options: {
			provider: { type: "string" },
			model: { type: "string" },
			"base-url": { type: "string" },
			thinking: { type: "string" },
			context: { type: "string" },
			steps: { type: "string" },
			quiet: { type: "boolean" },
			verbose: { type: "boolean" },
			plain: { type: "boolean" },
			continue: { type: "boolean", short: "c" },
		},
		allowPositionals: true,
		strict: false,
	});
	const workdir = process.cwd();
	const name = workspaceForDir(workdir);
	const saved = join(Workspace.baseDir(), name, "workspace.json");
	let ws: Workspace;
	if (existsSync(saved)) {
		ws = Workspace.open(name);
		// `--context` is the hyperparameter this harness exists to study, so it has
		// to be reachable on a session you are already in — not only when creating
		// one. Nobody knows the name of a workspace derived from a directory, and
		// making them find it out to change one number is the kind of thing that
		// stops a knob from being turned.
		if (str(values, "context")) {
			const config = ws.data.config;
			const overhead =
				estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined)) +
				estimateTokens(JSON.stringify(toolsFor(config.apps)));
			config.contextBudget = num(values, "context", DEFAULT_CONTEXT_BUDGET);
			const affordable = screenBudgetFor(config, overhead);
			const policy = screenFromContext(config.contextBudget, overhead);
			ws.data.viewport.budget = affordable ? Math.min(policy, affordable) : policy;
			ws.save();
		}
	} else {
		const fallback = str(values, "provider") ? { provider: str(values, "provider") as string, model: "" } : defaultProvider();
		ws = await createWorkspace(name, {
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
	};
	// The TUI needs a terminal to pin an editor to. Piped input — a script, a
	// test, someone's shell heredoc — gets the line-at-a-time front end, which
	// produces the same transcript without one.
	if (process.stdout.isTTY && process.stdin.isTTY && !flag(values, "plain")) await runTui(ws, options);
	else await converse(ws, options);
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
