/** umwelt as a pi extension: pi's loop, pi's screen, the world from core.
 *
 * pi owns the model call, the TUI, the session file and the retries. This
 * extension owns what the model *sees*: before every call it throws pi's
 * transcript away and hands over one rendered screen of the workspace's
 * windows, exactly as blit's own loop would. The tools are core's, registered
 * under their own names (five of them shadow pi's builtins), and each one
 * applies its action to the workspace the way the loop does. What pi keeps in
 * its session file is the person's messages and the model's replies — a
 * transcript for a person to scroll — while the workspace on disk is the
 * record the agent runs on, frames and journal included.
 *
 * So a step here is the same step as in blit: `beginStep` before the call,
 * `finishStep` after the turn. What differs is who asks the model.
 *
 *     pi -e path/to/umwelt.ts
 *
 * Headless, it also honours the runtime contract a bench relies on: with
 * `UMWELT_TRACE_DIR` set every step is traced, and with `UMWELT_RESULT_FILE`
 * set the run's summary is written when the agent settles — the same files a
 * `blit solve` leaves, so the same reader measures both.
 *
 *     UMWELT_RESULT_FILE=result.json pi -p -e path/to/umwelt.ts "the task" < /dev/null
 */

import { homedir } from "node:os";
import { join } from "node:path";
import type { AssistantMessage, ToolCall, Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { slack } from "@umwelt/app-slack/index.ts";
import { DEFAULT_APPS, installStandardApps } from "@umwelt/apps/index.ts";
import { knownAccounts } from "@umwelt/channels/accounts.ts";
import { bootstrapWorkspace, personActs, setApps, toolsFor } from "@umwelt/core/actions.ts";
import { registerApps } from "@umwelt/core/app.ts";
import { systemPrompt } from "@umwelt/core/prompt.ts";
import { summarize, traceMeta, writeResult } from "@umwelt/core/record.ts";
import { estimateTokens, renderWorkspace } from "@umwelt/core/render.ts";
import { isSpeaking, personSays } from "@umwelt/core/roles.ts";
import { type AppliedAction, applyCall, type BegunStep, beginStep, finishStep } from "@umwelt/core/step.ts";
import { envStore, type Store } from "@umwelt/core/store.ts";
import {
	DEFAULT_CONTEXT_BUDGET,
	MIN_WINDOW_BUDGET,
	screenFromContext,
	UNKNOWN_MODEL_RESERVE,
	Workspace,
	type WorkspaceConfig,
} from "@umwelt/core/workspace.ts";
import { loadKeys } from "blit/store.ts";

installStandardApps();
registerApps(slack);

/** The provider name a workspace carries when pi asks the model. */
const PROVIDER = "pi";

/**
 * The apps a session gets. With a person at the terminal, the board too — the
 * list both sides work — as the desktop does; headless, on a bench, there is
 * nobody to share it with. The tools are the same either way: an app's verbs
 * are data in the catalog, not tools, so `toolsFor` does not change with it.
 */
function appsFor(ctx: ExtensionContext): string[] {
	const list = ctx.hasUI ? [...DEFAULT_APPS, "board"] : [...DEFAULT_APPS];
	return process.env[SLACK_ENV] ? [...list, "slack"] : list;
}
const tools = toolsFor(DEFAULT_APPS);
const toolNames = tools.map((tool) => tool.name);

/**
 * How big a screen this session may draw.
 *
 * The same two bounds blit applies: what the model can physically hold,
 * less its output and this harness's overhead, and what pi's model metadata
 * says the context is. pi knows the model, so the physics comes from `ctx.model`
 * rather than from blit's own catalog.
 */
function screenBudget(ctx: ExtensionContext, config: WorkspaceConfig): number {
	const overhead =
		estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined)) + estimateTokens(JSON.stringify(tools));
	const context = ctx.model?.contextWindow ?? DEFAULT_CONTEXT_BUDGET;
	const policy = screenFromContext(context, overhead);
	if (!ctx.model)
		return Math.max(MIN_WINDOW_BUDGET, policy - Math.min(UNKNOWN_MODEL_RESERVE, Math.floor(context * 0.25)));
	const room = context - (ctx.model.maxTokens ?? 0) - overhead;
	return room > 2000 ? Math.min(policy, Math.floor(room)) : policy;
}

/**
 * Where this extension keeps its sessions: under pi's own directory, because a
 * pi user configures pi, not another program. `PI_UMWELT_HOME` moves it.
 *
 * Its secrets, though, are blit's: the key file under `~/.blit` that the
 * desktop's settings write. A Slack workspace added there is one this
 * extension can speak into, under the same name, without a second place to
 * put a token. Loaded into the environment once; what the shell exported wins.
 */
function store(): Store {
	loadKeys();
	return envStore(process.env.PI_UMWELT_HOME ?? join(homedir(), ".pi", "agent", "umwelt"));
}

/** The Slack account a headless run speaks as, when one is named. */
const SLACK_ENV = "PI_UMWELT_SLACK";

/** One workspace per pi session, in this extension's store. */
async function openWorkspace(ctx: ExtensionContext): Promise<Workspace> {
	const name = `pi-${ctx.sessionManager.getSessionId()}`;
	// Open what exists; create only what does not. A workspace that exists and
	// fails to open is a person's session with something wrong in it, and the
	// error is the right answer — not a fresh workspace quietly put in its place.
	if (Workspace.sessions(store(), ctx.cwd).some((session) => session.id === name)) {
		const ws = Workspace.open(store(), name, ctx.cwd);
		// The model may have changed since the session was last open; the screen
		// budget follows it.
		ws.data.config.model = ctx.model?.id ?? ws.data.config.model;
		ws.data.viewport.budget = screenBudget(ctx, ws.data.config);
		return ws;
	}
	{
		const config: WorkspaceConfig = {
			provider: PROVIDER,
			model: ctx.model?.id ?? null,
			workdir: ctx.cwd,
			apps: appsFor(ctx),
			order: "stable",
			retries: 0,
			contextBudget: ctx.model?.contextWindow ?? DEFAULT_CONTEXT_BUDGET,
			instructions: null,
			...(process.env[SLACK_ENV] ? { accounts: { slack: process.env[SLACK_ENV] } } : {}),
		};
		return bootstrapWorkspace(name, config, { store: store(), budget: screenBudget(ctx, config), cwd: ctx.cwd });
	}
}

function blocks(message: AssistantMessage): { text: string; thinking: string } {
	const parts = Array.isArray(message.content) ? message.content : [];
	return {
		text: parts
			.filter((block) => block.type === "text")
			.map((block) => ("text" in block ? block.text : ""))
			.join("\n"),
		thinking: parts
			.filter((block) => block.type === "thinking")
			.map((block) => ("thinking" in block ? block.thinking : ""))
			.join("\n"),
	};
}

/** What a chat post says, without the verb. */
function spoken(args: Record<string, unknown>): string {
	return String(args.input ?? "").replace(/^\s*post\b\s*/, "");
}

/** The arguments of a call on one line, for the row the TUI draws. */
function argsLine(args: Record<string, unknown>): string {
	return Object.entries(args)
		.map(([key, value]) => {
			const text = typeof value === "string" ? value : JSON.stringify(value);
			const flat = text.replace(/\s+/g, " ");
			return `${key}=${flat.length > 60 ? `${flat.slice(0, 57)}…` : flat}`;
		})
		.join(" ");
}

export default function (pi: ExtensionAPI) {
	let ws: Workspace | undefined;
	/** The step in flight: begun at the last `context`, finished at `turn_end`. */
	let begun: BegunStep | undefined;
	let calls: { name: string; arguments: Record<string, unknown> }[] = [];
	let actions: AppliedAction[] = [];
	/** Whether the agent has posted to the person this run: `done` rather than `idle`. */
	let spoke = false;
	let traced = false;
	/** A turn started by the person acting on an app, not by their saying anything. */
	let waking = false;
	const apps = () => ws?.data.config.apps ?? DEFAULT_APPS;

	function status(ctx: ExtensionContext): void {
		if (!ws) return;
		const screen = begun ? estimateTokens(begun.prompt) : 0;
		ctx.ui.setStatus(
			"umwelt",
			`umwelt · step ${ws.data.step} · ${ws.onScreen().length} windows · screen ${screen}/${ws.data.viewport.budget}`,
		);
	}

	// core's tools, one for one. Five of them shadow pi's builtins by name, which
	// is the point: the system prompt is core's and names them; the renderers are
	// ours because pi's expect the shape of its own results.
	for (const tool of tools) {
		pi.registerTool({
			name: tool.name,
			label: tool.name,
			description: tool.description,
			// The same TypeBox schema, typed by two packages that each vendor their
			// own TypeBox; structurally identical, nominally strangers.
			parameters: tool.parameters as never,
			async execute(toolCallId, params) {
				if (!ws) throw new Error("umwelt: no workspace open for this session");
				const args = (params ?? {}) as Record<string, unknown>;
				const call: ToolCall = { type: "toolCall", id: toolCallId, name: tool.name, arguments: args };
				calls.push({ name: tool.name, arguments: args });
				const applied = await applyCall(ws, tools, call);
				actions.push(applied);
				ws.save();
				// Speaking is an action in the chat app, and the model's loose text is
				// nobody's message — so what the person should read is the post, shown
				// in pi's transcript as a message of its own rather than as a tool row.
				if (isSpeaking(apps(), applied) && !applied.note.includes("rejected")) {
					spoke = true;
					pi.sendMessage({ customType: "umwelt-chat", content: spoken(args), display: true });
				}
				return { content: [{ type: "text", text: applied.note }], details: {} };
			},
			renderCall(args, theme) {
				const a = (args ?? {}) as Record<string, unknown>;
				if (isSpeaking(apps(), { name: tool.name, arguments: a }))
					return new Text(`${theme.fg("accent", "chat")} ${spoken(a)}`, 0, 0);
				return new Text(`${theme.fg("accent", tool.name)} ${argsLine(a)}`, 0, 0);
			},
			renderResult(result, _options, theme) {
				const first = result.content[0];
				const note = first && first.type === "text" ? first.text : "";
				return new Text(theme.fg("muted", note), 0, 0);
			},
		});
	}

	pi.on("session_start", async (_event, ctx) => {
		ws = await openWorkspace(ctx);
		begun = undefined;
		calls = [];
		actions = [];
		pi.setActiveTools(toolNames);
		status(ctx);
	});

	pi.on("session_shutdown", async () => {
		ws?.save();
	});

	// Nothing accumulates, so there is nothing to compact. pi's threshold is
	// measured on its own transcript, which the model never sees.
	pi.on("session_before_compact", async () => ({ cancel: true }));

	// The person spoke: into the chat window, where the agent will see it. Unless
	// the turn was started by `/act`, which already put what they did where the
	// agent will see it — the journal and the app's window — and said nothing.
	pi.on("before_agent_start", async (event, ctx) => {
		if (!ws) ws = await openWorkspace(ctx);
		// A new run is a new step: a screen rendered for a call that never came
		// back — an abort — is not what the model should see now.
		begun = undefined;
		if (waking) waking = false;
		else if (event.prompt.trim()) {
			personSays(ws, event.prompt, ws.data.step);
			ws.save();
			// Stamp the recording with what this run is, once, before the first
			// step — what `blit solve` does, so a trace from here replays the same.
			if (!traced) {
				traced = true;
				const cfg = ws.data.config;
				traceMeta({
					task: event.prompt,
					provider: cfg.provider,
					model: cfg.model,
					thinking: cfg.thinking ?? null,
					apps: cfg.apps,
					order: cfg.order,
					contextBudget: cfg.contextBudget ?? null,
					screenBudget: ws.data.viewport.budget,
					instructions: cfg.instructions ?? null,
					workdir: cfg.workdir,
				});
			}
		}
		return { systemPrompt: systemPrompt(ws.data.config.apps, ws.data.config.instructions ?? undefined) };
	});

	// Before every model call: one screen, and nothing else. A retry of the same
	// step reuses the screen it already rendered.
	pi.on("context", async (_event, ctx) => {
		if (!ws) return;
		if (!begun) begun = beginStep(ws);
		status(ctx);
		return { messages: [{ role: "user", content: begun.prompt, timestamp: Date.now() }] };
	});

	// The model answered and its tools ran: the step is over, record it.
	pi.on("turn_end", async (event, ctx) => {
		if (!ws || !begun) return;
		const message = event.message;
		if (message.role !== "assistant") return;
		const { text, thinking } = blocks(message);
		finishStep(ws, begun, { text, thinking, calls, actions, usage: message.usage as Usage | undefined });
		begun = undefined;
		calls = [];
		actions = [];
		status(ctx);
	});

	// The run is over: leave the summary a bench reads, if one was asked for.
	// `agent_end` may fire before a retry or a queued follow-up, and the file is
	// rewritten each time, so what is left is the state at the last ending.
	pi.on("agent_end", async () => {
		if (!ws) return;
		ws.save();
		writeResult(summarize(ws, spoke ? "done" : "idle", ws.data.step));
	});

	// The person's hands on an app, from the terminal: `/act board add "ship 0.2"`.
	// The same door the agent's actions go through, marked as theirs, and a turn
	// for the agent to look at what changed — through the user-prompt path, since
	// that is the one that carries core's system prompt.
	pi.registerCommand("act", {
		description: 'Act on an app as yourself: /act <app> <input>, e.g. /act board add "write the changelog"',
		handler: async (args, ctx) => {
			if (!ws) {
				ctx.ui.notify("umwelt: no workspace yet", "warning");
				return;
			}
			const m = /^\s*(\S+)\s+([\s\S]*)$/.exec(args);
			if (!m) {
				ctx.ui.notify("usage: /act <app> <input>", "warning");
				return;
			}
			const [, app = "", input = ""] = m;
			// Not in the middle of the agent's step: the world changes between
			// steps, as it does on the desktop, so what the agent looked at when
			// it decided is what it acted on.
			await ctx.waitForIdle();
			const call: ToolCall = { type: "toolCall", id: `act-${Date.now()}`, name: "app", arguments: { app, input } };
			// A refusal is a line in the app's own window, as it is for the agent,
			// and the journal has the act either way — so the world changed, and
			// the agent is woken to look, refusal included, as on the desktop.
			const result = await personActs(ws, call, { workdir: ws.data.config.workdir });
			ws.save();
			ctx.ui.notify(result.note, "info");
			waking = true;
			pi.sendUserMessage(`(user · ${app} ${input.trim()})`);
		},
	});

	// Slack, as blit offers it: an account is a token under a name in blit's
	// key file, and a session speaks as one of them. `/slack` lists them,
	// `/slack <name>` puts the app on with that identity, `/slack off` takes it
	// off again — the same per-session choice the desktop's chat sheet makes.
	pi.registerCommand("slack", {
		description: "Speak into Slack as one of blit's accounts: /slack [<account> | off]",
		handler: async (args, ctx) => {
			if (!ws) {
				ctx.ui.notify("umwelt: no workspace yet", "warning");
				return;
			}
			const known = knownAccounts(store());
			const wanted = args.trim();
			const current = ws.data.config.accounts?.slack;
			if (!wanted) {
				const list = known.length
					? known.join(", ")
					: "none — add one in blit's settings, or put UMWELT_KEY_SLACK_<NAME> in ~/.blit/.env";
				ctx.ui.notify(`slack: ${current ? `speaking as ${current}` : "off"} · accounts: ${list}`, "info");
				return;
			}
			await ctx.waitForIdle();
			const actx = { workdir: ws.data.config.workdir };
			if (wanted === "off") {
				await setApps(
					ws,
					ws.data.config.apps.filter((name) => name !== "slack"),
					actx,
				);
				if (ws.data.config.accounts) delete ws.data.config.accounts.slack;
				ws.save();
				ctx.ui.notify("slack: off", "info");
				return;
			}
			if (!known.includes(wanted)) {
				ctx.ui.notify(`slack: no account '${wanted}' — have: ${known.join(", ") || "none"}`, "error");
				return;
			}
			ws.data.config.accounts = { ...(ws.data.config.accounts ?? {}), slack: wanted };
			if (!ws.data.config.apps.includes("slack")) await setApps(ws, [...ws.data.config.apps, "slack"], actx);
			ws.save();
			ctx.ui.notify(`slack: speaking as ${wanted}`, "info");
		},
	});

	// The agent's screen, as text: the very prompt the next call would carry.
	pi.registerCommand("screen", {
		description: "What the agent is looking at: its screen, as the model reads it",
		handler: async (_args, ctx) => {
			if (!ws) {
				ctx.ui.notify("umwelt: no workspace yet", "warning");
				return;
			}
			pi.sendMessage({ customType: "umwelt-screen", content: renderWorkspace(ws), display: true });
		},
	});

	pi.registerCommand("umwelt", {
		description: "Where this session's workspace is, and how big its screen is",
		handler: async (_args, ctx) => {
			if (!ws) {
				ctx.ui.notify("umwelt: no workspace yet", "warning");
				return;
			}
			const lines = [
				`workspace ${ws.root}`,
				`step ${ws.data.step} · ${ws.windows.length} windows (${ws.onScreen().length} on screen) · screen budget ${ws.data.viewport.budget} tokens`,
				`apps ${ws.data.config.apps.join(", ")}`,
			];
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}
