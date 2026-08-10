/** The agent's action set: syscalls, a few window controls, and the apps that
 * still own tools of their own.
 *
 * The syscalls are as direct as any conventional agent's tools. An earlier
 * version made the *action surface* the difference between this harness and a
 * message list — no tool named its object, everything had to be navigated to —
 * and it measured badly: twice the steps for the same work. Cost control belongs
 * in the render, not the interaction.
 *
 * What is left here is small on purpose. Window controls exist because the agent
 * may sometimes want to manage its own context — close something, give a window
 * more room, scroll back — not because it has to in order to work.
 */

import { Type, type Tool, type ToolCall } from "@earendil-works/pi-ai";
import { enabledApps, getApp, type AppCtx, type RunCtx } from "./apps/index.ts";
import { sayToUser } from "./apps/chat.ts";
import { appendEntries } from "./apps/journal.ts";
import { slice } from "./render.ts";
import { isSyscall, runSyscall, SYSCALLS } from "./syscalls.ts";
import { push, Workspace, type Anchor, type WindowState, type WorkspaceConfig } from "./workspace.ts";

const MIN_BUDGET = 40;

export interface ActionResult {
	/** One line for the journal and the step report. */
	note: string;
	/** Set by `done`: the agent is yielding the turn. */
	finished?: boolean;
}

const windowArg = Type.Optional(Type.String({ description: "Window id, e.g. 'w3'. Defaults to the focused window." }));

/** Controls over the agent's own context. None of them are needed to do work. */
export function wmTools(): Tool[] {
	return [
		{
			name: "resize",
			description:
				"Pin a window to a fixed token budget instead of its share of the screen. Windows normally size " +
				"themselves — a lone editor already expands to fill the screen — so reach for this only to hold one " +
				"window large while others are open. Pass tokens as a number to pin, or 'auto' to share again.",
			parameters: Type.Object({
				window: windowArg,
				tokens: Type.Union([
					Type.Number({ description: `at least ${MIN_BUDGET}, up to the whole screen budget` }),
					Type.Literal("auto"),
				]),
			}),
		},
		{
			name: "scroll_window",
			description: "Scroll a window's content. Positive goes toward later lines, negative toward earlier ones.",
			parameters: Type.Object({
				window: windowArg,
				by: Type.Optional(Type.Number({ description: "Lines to scroll by." })),
				to: Type.Optional(Type.String({ description: "'top', 'bottom', or a line number." })),
			}),
		},
		{
			name: "close",
			description:
				"Close a window you are finished with. Its state is gone; anything you still need, read again. Docked " +
				"windows cannot be closed.",
			parameters: Type.Object({ window: Type.String({ description: "Window id." }) }),
		},
		{
			name: "focus",
			description: "Bring a window back onto the screen if it has fallen off.",
			parameters: Type.Object({ window: Type.String({ description: "Window id." }) }),
		},
		{
			name: "screen_budget",
			description:
				"Set the whole screen's token budget. Windows are packed in order until it is spent, so a smaller " +
				"budget means fewer windows visible and a cheaper prompt.",
			parameters: Type.Object({ tokens: Type.Number({ description: "Total tokens of window content." }) }),
		},
		{
			name: "done",
			description:
				"End your turn and hand `summary` to the user — it is delivered as your message, so there is no " +
				"need to `chat_say` the same thing first. Use `chat_say` only to say something mid-task.",
			parameters: Type.Object({
				summary: Type.String({ description: "What you did, or what you need. This is what the user reads." }),
			}),
		},
	];
}

/** The complete tool set: syscalls, window controls, and app-owned tools. */
export function toolsFor(apps: string[]): Tool[] {
	const tools: Tool[] = [...SYSCALLS, ...wmTools()];
	for (const def of enabledApps(apps)) tools.push(...(def.tools ?? []));
	return tools;
}

/** Which app owns a tool name, if any. */
function ownerOf(apps: string[], toolName: string): string | undefined {
	return apps.find((name) => (getApp(name).tools ?? []).some((tool) => tool.name === toolName));
}

function numberArg(args: Record<string, unknown>, name: string): number | undefined {
	const value = args[name];
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringArg(args: Record<string, unknown>, name: string): string | undefined {
	const value = args[name];
	return typeof value === "string" ? value : undefined;
}

function clamp(value: number, lo: number, hi: number): number {
	return Math.min(hi, Math.max(lo, Math.round(value)));
}

/**
 * Create a workspace and open the windows every run starts with.
 *
 * This lives here, next to `openWindow`, because two callers must agree on it
 * exactly: the CLI that starts a real run, and `replay`, which rebuilds the
 * workspace a recording started from. If they drift by one window, every
 * replayed step diverges at the first screen and the comparison is worthless.
 */
export async function bootstrapWorkspace(
	name: string,
	config: WorkspaceConfig,
	options: { budget?: number; cwd?: string; bare?: boolean } = {},
): Promise<Workspace> {
	const ws = Workspace.create(name, config, options.cwd);
	if (options.budget !== undefined) ws.data.viewport.budget = options.budget;

	// A workspace with no windows cannot be talked to. Open the chat the user
	// speaks through, and a files window on the workdir as the way in.
	if (!options.bare) {
		const ctx: AppCtx = { workdir: config.workdir };
		if (config.apps.includes("chat")) await openWindow(ws, "chat", "user", ctx);
		if (config.apps.includes("files")) await openWindow(ws, "files", "", ctx);
		// Docked, so it is never in the way; created up front, because an agent
		// that has to open its own memory will not think to until too late.
		if (config.apps.includes("tasks")) await openWindow(ws, "tasks", "", ctx);
		if (config.apps.includes("journal")) await openWindow(ws, "journal", "", ctx);
	}
	ws.save();
	return ws;
}

/** Create and place a window. */
export async function openWindow(
	ws: Workspace,
	app: string,
	arg: string | undefined,
	ctx: AppCtx,
	size?: { tokens?: number },
): Promise<WindowState> {
	const def = getApp(app);
	// A docked window is a singleton: a second journal is not a feature.
	if (def.defaults.dock) {
		const existing = ws.windows.find((win) => win.app === app);
		if (existing) return existing;
	}
	const win: WindowState = {
		id: ws.newId(),
		app,
		title: "",
		// budget is recomputed every render; weight seeds from the app default,
		// and an explicit `tokens` at creation pins the window to that size.
		budget: def.defaults.budget,
		weight: def.defaults.budget,
		fixed: size?.tokens ? clamp(size.tokens, MIN_BUDGET, ws.data.viewport.budget) : null,
		anchor: def.defaults.anchor as Anchor,
		scroll: 0,
		pinned: def.defaults.pinned ?? false,
		dock: def.defaults.dock ?? false,
		lines: [],
		state: {},
		blockHash: "",
		// A new window is the newest damage on the screen: it paints last.
		changedAt: ws.data.step + 1,
	};
	await def.open(arg ?? "", win, ctx);
	ws.insert(win);
	return win;
}

/**
 * Which window an app tool addresses. Only `chat` and `journal` still have
 * tools, and there is one of each, so this rarely has to choose.
 */
function addressee(ws: Workspace, app: string): WindowState {
	const focused = ws.focused();
	if (focused?.app === app) return focused;
	const candidates = ws.windows.filter((win) => win.app === app);
	if (candidates.length === 1) return candidates[0] as WindowState;
	if (!candidates.length) throw new Error(`no ${app} window is open`);
	throw new Error(`several ${app} windows are open (${candidates.map((win) => win.id).join(", ")}) — \`focus\` one`);
}

/** Scroll a window's content, normalising direction across anchors. */
function scrollWindow(win: WindowState, by: number | undefined, to: string | undefined): string {
	if (to !== undefined) {
		const asNumber = Number(to);
		const shown = slice(win).lines.length || 1;
		if (to === "top") win.scroll = win.anchor === "top" ? 0 : Math.max(0, win.lines.length - shown);
		else if (to === "bottom") win.scroll = win.anchor === "top" ? Math.max(0, win.lines.length - shown) : 0;
		else if (Number.isFinite(asNumber)) {
			const line = clamp(asNumber, 1, Math.max(1, win.lines.length));
			win.scroll = win.anchor === "top" ? line - 1 : Math.max(0, win.lines.length - line - shown + 1);
		} else throw new Error(`scroll_window: 'to' must be 'top', 'bottom' or a line number (got '${to}')`);
	}
	if (by !== undefined) {
		const delta = win.anchor === "top" ? by : -by;
		win.scroll = clamp(win.scroll + delta, 0, Math.max(0, win.lines.length - 1));
	}
	return `${win.id} scrolled (offset ${win.scroll})`;
}

/** Apply one action to the workspace. Errors come back as notes, never throw. */
export async function applyAction(ws: Workspace, call: ToolCall, ctx: AppCtx): Promise<ActionResult> {
	const args = call.arguments as Record<string, unknown>;
	const apps = ws.data.config.apps;
	try {
		// A syscall does the work and leaves the result in a window.
		if (isSyscall(call.name)) {
			try {
				const result = await runSyscall(ws, call.name, args, ctx, (app, arg) => openWindow(ws, app, arg, ctx));
				return { note: result.note };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { note: `${call.name} failed: ${message}` };
			}
		}

		const owner = ownerOf(apps, call.name);
		if (owner) {
			const win = addressee(ws, owner);
			const def = getApp(owner);
			const runCtx: RunCtx = {
				ws,
				win,
				env: ctx,
				openWindow: (app, arg) => openWindow(ws, app, arg, ctx),
			};
			try {
				const note = await def.run?.(call.name, args, runCtx);
				return { note: `${win.id}: ${note ?? "ok"}` };
			} catch (error) {
				// An app prints its errors in its own window, the way a TUI does.
				const message = error instanceof Error ? error.message : String(error);
				push(win, `[error] ${message}`);
				return { note: `${win.id}: ${message}` };
			}
		}

		switch (call.name) {
			case "close": {
				const id = stringArg(args, "window") ?? "";
				const win = ws.find(id);
				if (win.dock) return { note: `${id} is docked and cannot be closed` };
				ws.remove(id);
				return { note: `closed ${id} ${win.app}` };
			}
			case "focus": {
				const id = stringArg(args, "window") ?? "";
				ws.focus(id);
				return { note: `focused ${id}` };
			}
			case "scroll_window": {
				const win = ws.target(stringArg(args, "window"));
				return { note: scrollWindow(win, numberArg(args, "by"), stringArg(args, "to")) };
			}
			case "resize": {
				const win = ws.target(stringArg(args, "window"));
				// `auto` (or 0) hands the window back to the shared budget; a number
				// pins it to that size, taking its share off the top.
				const raw = stringArg(args, "tokens") ?? numberArg(args, "tokens");
				if (raw === "auto" || raw === 0) {
					win.fixed = null;
					ws.allocateBudgets();
					return { note: `${win.id} shares the budget again (~${win.budget} tokens now)` };
				}
				const tokens = numberArg(args, "tokens");
				if (tokens === undefined) throw new Error("resize needs a token budget, or 'auto' to share again");
				// The screen budget is the only ceiling — a window may be pinned as
				// large as the whole context window, no smaller than readable.
				win.fixed = clamp(tokens, MIN_BUDGET, ws.data.viewport.budget);
				ws.allocateBudgets();
				return { note: `${win.id} pinned to ~${win.budget} tokens; the rest share what's left` };
			}
			case "screen_budget": {
				const tokens = clamp(numberArg(args, "tokens") ?? ws.data.viewport.budget, 200, 200_000);
				ws.data.viewport.budget = tokens;
				ws.clampViewport();
				return { note: `screen budget is ~${tokens} tokens (${ws.onScreen().length} window(s) fit)` };
			}
			case "done": {
				// The summary *is* the message. Requiring `chat_say` first cost a whole
				// step at the end of most runs — the agent said its piece in one turn
				// and ended the turn in the next, because ending and speaking were two
				// tools. Nobody says goodbye and then separately hangs up.
				const summary = (stringArg(args, "summary") ?? "").trim();
				if (summary) {
					const chat = ws.windows.find((win) => win.app === "chat");
					if (chat) {
						push(chat, `agent: ${summary}`);
						chat.scroll = 0;
						sayToUser(summary);
					}
				}
				return { note: `done: ${summary}`, finished: true };
			}
			default:
				return { note: `unknown action '${call.name}'` };
		}
	} catch (error) {
		return { note: `${call.name} failed: ${error instanceof Error ? error.message : String(error)}` };
	}
}

/**
 * Actions that only change what the agent is looking at.
 *
 * A minority now that syscalls do the work directly, but the distinction still
 * matters: the idle warning measures how long since something *happened*, not
 * how long since something was looked at.
 */
const NAVIGATION = new Set([
	"close",
	"focus",
	"resize",
	"scroll_window",
	"screen_budget",
	"read",
	"ls",
	"grep",
	"journal_find",
	"journal_expand",
]);

export function isConsequential(name: string): boolean {
	return !NAVIGATION.has(name);
}

/**
 * Record a step.
 *
 * Everything is recorded, navigation included — the journal elides each entry
 * rather than dropping it, so completeness is affordable and the agent decides
 * what is worth expanding. `lastChangeStep` still only advances on actions with
 * consequences.
 */
export function recordStep(
	ws: Workspace,
	step: number,
	text: string,
	actions: { name: string; arguments?: Record<string, unknown>; note: string }[],
): void {
	if (!text.trim() && !actions.length) return;
	const consequential = actions.some((action) => isConsequential(action.name));
	for (const win of ws.windows) {
		if (win.app !== "journal") continue;
		appendEntries(win, step, text, actions);
		if (consequential) win.state.lastChangeStep = step;
	}
}
