/** The agent's action set: window-manager verbs plus each app's own tools.
 *
 * The tool list is static — every enabled app contributes its tools up front,
 * and they stay in the prompt whether or not that app has focus. What is *not*
 * static is what they address: an app tool carries no object, so it resolves
 * against the UI. `editor_replace` edits whichever tab the editor says is
 * current; `files_delete` deletes whichever entry the cursor is on.
 *
 * That is the experiment. A conventional `edit_file(path, old, new)` cannot be
 * aimed wrongly without the model saying the wrong path out loud; this can, and
 * whether a model keeps it aimed correctly is what we are trying to find out.
 */

import { StringEnum, Type, type Tool, type ToolCall } from "@earendil-works/pi-ai";
import { enabledApps, getApp, type AppCtx, type RunCtx } from "./apps/index.ts";
import { appendHistory } from "./apps/journal.ts";
import { slice } from "./render.ts";
import { push, type Anchor, type WindowState, type Workspace } from "./workspace.ts";

const MIN_BUDGET = 40;
const MAX_BUDGET = 20000;

export interface ActionResult {
	/** One line for the journal and the step report. */
	note: string;
	/** Set by `done`: the agent is yielding the turn. */
	finished?: boolean;
}

const windowArg = Type.Optional(Type.String({ description: "Window id, e.g. 'w3'. Defaults to the focused window." }));

/** Tools that manage windows themselves; present regardless of which apps are enabled. */
export function wmTools(apps: string[]): Tool[] {
	return [
		{
			name: "open",
			description:
				`Open a new window for an app (${apps.join(", ")}), as a new column to the right of the focused one, ` +
				"and focus it. A window costs tokens every turn it is on screen.",
			parameters: Type.Object({
				// An enum, so an app that is not enabled cannot be asked for at all.
				app: StringEnum(apps, { description: "Which app to open." }),
				arg: Type.Optional(Type.String({ description: "Initial argument: a path, a directory." })),
				tokens: Type.Optional(Type.Number({ description: "Token budget for the new window." })),
			}),
		},
		{
			name: "close",
			description:
				"Close a window. Its state is gone — an editor forgets which tabs were open. Docked windows cannot " +
				"be closed.",
			parameters: Type.Object({ window: Type.String({ description: "Window id to close." }) }),
		},
		{
			name: "focus",
			description:
				"Focus a window, scrolling the strip until it is on screen. App tools prefer the focused window, so " +
				"this is also how you aim them when several windows run the same app.",
			parameters: Type.Object({ window: Type.String({ description: "Window id to focus." }) }),
		},
		{
			name: "scroll_screen",
			description:
				"Move the screen along the window sequence. Negative goes back, positive forward. Windows that fall " +
				"off keep their state and cost nothing until they come back.",
			parameters: Type.Object({ by: Type.Number({ description: "Windows to move by." }) }),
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
			name: "resize",
			description:
				"Set a window's token budget: how much of it reaches you, every turn, from now on. Bigger means you " +
				"see more of that window and less of everything else, because the screen has a budget too.",
			parameters: Type.Object({
				window: windowArg,
				tokens: Type.Number({ description: `Token budget, ${MIN_BUDGET}-${MAX_BUDGET}.` }),
			}),
		},
		{
			name: "move",
			description: "Move a window along the sequence, so related windows sit on one screen together.",
			parameters: Type.Object({
				window: Type.String({ description: "Window id to move." }),
				by: Type.Number({ description: "Places to move by; negative is earlier." }),
			}),
		},
		{
			name: "pin",
			description: "Pin or unpin a window. A pinned window is rendered wherever the viewport is.",
			parameters: Type.Object({
				window: Type.String({ description: "Window id." }),
				pinned: Type.Boolean({ description: "true to pin, false to unpin." }),
			}),
		},
		{
			name: "screen_budget",
			description:
				"Set the whole screen's token budget. Windows are packed in sequence order until it is spent, so a " +
				"smaller budget means fewer windows visible and a cheaper prompt.",
			parameters: Type.Object({ tokens: Type.Number({ description: "Total tokens of window content." }) }),
		},
		{
			name: "done",
			description:
				"Yield the turn back to the user. Say what you need to say with `chat_say` first — `done` is not a " +
				"message, it just ends your turn.",
			parameters: Type.Object({ summary: Type.String({ description: "One line: what you did or what you need." }) }),
		},
	];
}

/** Free-text input, only offered when an enabled app is driven that way. */
const typeTool: Tool = {
	name: "type",
	description:
		"Type into a window, as you would into a TUI. Valid input depends on the app (see the app catalog in the " +
		"system prompt). Input may be multi-line.",
	parameters: Type.Object({
		window: windowArg,
		input: Type.String({ description: "The line (or lines) to type." }),
	}),
};

/** The complete tool set for a workspace: window manager + every enabled app. */
export function toolsFor(apps: string[]): Tool[] {
	const defs = enabledApps(apps);
	const tools: Tool[] = [...wmTools(apps)];
	for (const def of defs) tools.push(...(def.tools ?? []));
	if (defs.some((def) => def.input)) tools.push(typeTool);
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

/** Create and place a window. Shared by the CLI, the agent's `open`, and `files`. */
export async function openWindow(
	ws: Workspace,
	app: string,
	arg: string | undefined,
	ctx: AppCtx,
	size?: { tokens?: number },
): Promise<WindowState> {
	const def = getApp(app);
	// A docked window is a singleton: a second scratchpad is not a feature.
	if (def.defaults.dock) {
		const existing = ws.windows.find((win) => win.app === app);
		if (existing) return existing;
	}
	const win: WindowState = {
		id: ws.newId(),
		app,
		title: "",
		budget: size?.tokens ? clamp(size.tokens, MIN_BUDGET, MAX_BUDGET) : def.defaults.budget,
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
 * Which window an app tool addresses.
 *
 * The focused window wins, which is what makes `focus` a real aiming action.
 * Failing that, an unambiguous window of the right app is used — refusing to
 * guess between two editors is better than editing the wrong file.
 */
function addressee(ws: Workspace, app: string): WindowState {
	const focused = ws.focused();
	if (focused?.app === app) return focused;
	const candidates = ws.windows.filter((win) => win.app === app);
	if (candidates.length === 1) return candidates[0] as WindowState;
	if (!candidates.length) throw new Error(`no ${app} window is open — \`open\` one first`);
	throw new Error(
		`several ${app} windows are open (${candidates.map((win) => win.id).join(", ")}) — \`focus\` the one you mean`,
	);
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
		// An app tool: resolve the window it means, then hand it over.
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
			case "type": {
				const win = ws.target(stringArg(args, "window"));
				const input = stringArg(args, "input") ?? "";
				ws.focus(win.id);
				try {
					const note = await getApp(win.app).input?.(input, win, ctx);
					return { note: `${win.id}: ${note ?? "ok"}` };
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					push(win, `[error] ${message}`);
					win.scroll = 0;
					return { note: `${win.id}: ${message}` };
				}
			}
			case "open": {
				const app = stringArg(args, "app") ?? "";
				if (!apps.includes(app)) {
					return { note: `open failed: '${app}' is not available here (apps: ${apps.join(", ")})` };
				}
				const win = await openWindow(ws, app, stringArg(args, "arg"), ctx, { tokens: numberArg(args, "tokens") });
				return { note: `opened ${win.id} ${app}${win.title ? ` (${win.title})` : ""}` };
			}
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
			case "scroll_screen": {
				ws.scrollStrip(Math.round(numberArg(args, "by") ?? 0));
				return { note: `screen starts at #${ws.data.viewport.left + 1}` };
			}
			case "scroll_window": {
				const win = ws.target(stringArg(args, "window"));
				return { note: scrollWindow(win, numberArg(args, "by"), stringArg(args, "to")) };
			}
			case "resize": {
				const win = ws.target(stringArg(args, "window"));
				const tokens = numberArg(args, "tokens");
				if (tokens === undefined) throw new Error("resize needs a token budget");
				win.budget = clamp(tokens, MIN_BUDGET, MAX_BUDGET);
				// Packing reserves a window's whole budget whether it uses it or not, so
				// growing one can push others off. Say so rather than let it happen quietly.
				return {
					note:
						`${win.id} now gets ~${win.budget} tokens ` +
						`(${ws.onScreen().length} of ${ws.sequence.length} window(s) now fit in the ` +
						`~${ws.data.viewport.budget}-token screen)`,
				};
			}
			case "move": {
				const id = stringArg(args, "window") ?? "";
				const by = Math.round(numberArg(args, "by") ?? 0);
				const from = ws.windows.findIndex((w) => w.id === id);
				if (from < 0) throw new Error(`no window '${id}'`);
				const [win] = ws.windows.splice(from, 1);
				if (!win) throw new Error(`no window '${id}'`);
				ws.windows.splice(clamp(from + by, 0, ws.windows.length), 0, win);
				ws.focus(id);
				return { note: `moved ${id} to column ${ws.windows.findIndex((w) => w.id === id) + 1}` };
			}
			case "pin": {
				const id = stringArg(args, "window") ?? "";
				const win = ws.find(id);
				win.pinned = args.pinned === true;
				return { note: `${id} ${win.pinned ? "pinned" : "unpinned"}` };
			}
			case "screen_budget": {
				const tokens = clamp(numberArg(args, "tokens") ?? ws.data.viewport.budget, 200, 200_000);
				ws.data.viewport.budget = tokens;
				ws.clampViewport();
				return { note: `screen budget is ~${tokens} tokens (${ws.onScreen().length} window(s) fit)` };
			}
			case "done": {
				return { note: `done: ${stringArg(args, "summary") ?? ""}`, finished: true };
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
 * They are the overwhelming majority of calls — 86% on a measured run — and
 * recording them is what turns a history into noise. The remainder is the set
 * of things that actually happened.
 */
const NAVIGATION = new Set([
	"open",
	"close",
	"focus",
	"move",
	"pin",
	"resize",
	"scroll_screen",
	"scroll_window",
	"screen_budget",
	"editor_tab",
	"editor_goto",
	"editor_peek",
	"files_select",
	"files_up",
	"files_open",
]);

export function isConsequential(name: string): boolean {
	return !NAVIGATION.has(name);
}

/**
 * Record a step where something happened.
 *
 * The journal gets one line of what the agent said it was doing, then the
 * actions that changed something. Steps that only moved the view are not
 * recorded at all — which is deliberate, because the gap between the last
 * recorded step and the current one is then visible, and a long gap is exactly
 * the signal an agent stuck in a navigation loop needs.
 */
export function recordStep(
	ws: Workspace,
	step: number,
	text: string,
	actions: { name: string; note: string }[],
): void {
	const changes = actions.filter((action) => isConsequential(action.name));
	if (!changes.length) return;
	const said = text.trim().split("\n")[0]?.trim();
	const lines = [...(said ? [said] : []), ...changes.map((a) => `· ${a.note}`)];
	for (const win of ws.windows) {
		if (win.app !== "journal") continue;
		appendHistory(win, step, lines);
		win.state.lastChangeStep = step;
	}
}
