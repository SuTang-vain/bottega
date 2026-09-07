/** The agent's action set: what each app can do, and a few window controls.
 *
 * An app's actions are as direct as any conventional agent's tools. An earlier
 * version made the *action surface* the difference between this harness and a
 * message list — no tool named its object, everything had to be navigated to —
 * and it measured badly: twice the steps for the same work. Cost control belongs
 * in the render, not the interaction.
 *
 * What is left here is small on purpose. Window controls exist because the agent
 * may sometimes want to manage its own context — close something, give a window
 * more room, scroll back — not because it has to in order to work.
 */

import { basename } from "node:path";
import { type Tool, type ToolCall, Type } from "@earendil-works/pi-ai";
import { type ActCtx, type Actor, type AppCtx, enabledApps, getApp, type RunCtx } from "./app.ts";
import { slice } from "./render.ts";
import { memoryApp } from "./roles.ts";
import type { Store } from "./store.ts";
import { type Anchor, push, type WindowState, Workspace, type WorkspaceConfig } from "./workspace.ts";

const MIN_BUDGET = 40;

export interface ActionResult {
	/** One line for the journal and the step report. */
	note: string;
}

const windowArg = Type.Optional(Type.String({ description: "Window id, e.g. 'w3'. Defaults to the focused window." }));

/** Controls over the agent's own context. None of them are needed to do work. */
export function wmTools(apps: string[] = []): Tool[] {
	// `close` only offers to keep a note when there is somewhere to keep it. The
	// prompt never advertises a capability the workspace does not have, and a
	// parameter that silently does nothing is the worst kind of advertisement.
	const canKeep = memoryApp(apps) !== undefined;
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
				"Stop showing something, and stop paying for it. Names one or more things — a window id, a file " +
				"open in the editor, a command, a search — or an app, which stands for every window it has: " +
				"`close terminal` puts down forty commands at once. Nothing is destroyed: the file is still on " +
				"disk and reads back. Docked windows cannot be closed, and are simply kept.",
			parameters: Type.Object({
				target: Type.Union([Type.String(), Type.Array(Type.String())], {
					description:
						"What to close: a window id ('w4'), what a window is showing ('src/solver.py'), or an " +
						"app name standing for all of its windows ('terminal'). Pass a list to close several " +
						"at once — ['w7', 'src/solver.py'].",
				}),
				...(canKeep
					? {
							note: Type.Optional(
								Type.String({
									description:
										"What this taught you, kept as a note after it is gone — 'the config lives " +
										"in settings/base.py', 'parse_row returns None on a blank line'. This is the " +
										"last moment you can keep it: afterwards it is off the screen and you have " +
										"no other memory of it. Leave it out when there is nothing worth keeping — a " +
										"note that only says what you closed is worse than none.",
								}),
							),
						}
					: {}),
			}),
		},
		{
			name: "open",
			description:
				"Open an app's window. Reading, writing or running something already opens the window its result " +
				"belongs in, so this is for the rest: getting back one you closed, or a second terminal to leave a " +
				"server running in. `arg` is the app's starting point — a directory for a terminal or a file list.",
			parameters: Type.Object({
				app: Type.String({ description: "App name." }),
				arg: Type.Optional(Type.String({ description: "Where it should start, if the app takes one." })),
			}),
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
	];
}

/**
 * The one door to every app, the way `sh` is the one door to every program.
 *
 * It takes an app name and a line of text, and that shape is the whole point: it
 * does not change when an app is added, so an app can be *installed* — into a
 * running session, even — without rewriting the tool schemas that the request's
 * cached prefix sits behind. An app that shipped its own tools could not be,
 * because every session that gained it would pay a full cache miss and every
 * session that lacked it would be reading a different system prompt.
 *
 * What each app understands is in the catalog, under its name, as `verb <args> —
 * what it does` lines. So the schema is fixed and the vocabulary is data.
 */
const APP_TOOL: Tool = {
	name: "app",
	description:
		"Drive an app by name. `sh` runs a program; this runs an app — `app(app='channels', input='open #eng')`. " +
		"The verbs each app takes are listed under it in the app catalog, and the result appears in that app's own " +
		"window rather than coming back to you as text. Apps that have tools of their own are used through those " +
		"instead; this is for the ones the catalog lists verbs for.",
	parameters: Type.Object({
		app: Type.String({ description: "App name, as the catalog spells it." }),
		input: Type.String({ description: "A verb and its arguments, e.g. 'post #eng the deploy is green'." }),
	}),
};

/** The complete tool set: window controls, and what each enabled app can do. */
export function toolsFor(apps: string[]): Tool[] {
	const tools: Tool[] = [...wmTools(apps)];
	// Only where something answers it. The prompt never advertises a capability
	// the workspace does not have, and a tool with no app behind it is the worst
	// kind of advertisement.
	if (enabledApps(apps).some((def) => def.verbs?.length)) tools.push(APP_TOOL);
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
	options: { store: Store; budget?: number; cwd?: string; bare?: boolean },
): Promise<Workspace> {
	const ws = Workspace.create(options.store, name, config, options.cwd);
	if (options.budget !== undefined) ws.data.viewport.budget = options.budget;

	// A workspace with no windows cannot be talked to. Each app says whether it
	// starts open — the conversation does, a listing of the workdir does, so does
	// every singleton the screen always carries. Naming them here instead meant
	// a new one was added in two files, and this was the file that got forgotten:
	// the agent's own memory existed, was reachable by tool, and was never on
	// screen unless something happened to open it.
	if (!options.bare) {
		const ctx: AppCtx = { workdir: config.workdir };
		for (const name of config.apps) {
			const arg = getApp(name).openAtStart;
			if (arg !== undefined) await openWindow(ws, name, arg, ctx);
		}
	}
	ws.save();
	return ws;
}

/**
 * Another session for the same project, configured the same way.
 *
 * There used to be a reset that emptied the workspace in place, and it had to
 * destroy a conversation to produce a blank screen. A session is a directory —
 * starting another costs nothing and leaves the last one where `blit list` can
 * find it, so nothing has to be thrown away to start over.
 *
 * What carries is what the session is *about*: the working directory, the model,
 * the context budget. What does not is everything the last one accumulated.
 */
/**
 * Change which apps a workspace has, while it is running.
 *
 * An app that leaves takes its windows with it: they were views of a
 * capability the agent no longer has, and a window nothing can act on is a
 * window standing for a lie. An app that arrives opens what it opens at the
 * start of a run, so the agent finds out about it the way it finds out about
 * everything — by seeing it. The tools follow on the next step, because the
 * loop asks for them from the config every time.
 */
export async function setApps(ws: Workspace, apps: string[], ctx: AppCtx): Promise<void> {
	const next = [...new Set(apps)];
	for (const name of next) getApp(name); // fail before anything is closed
	const gone = new Set(ws.data.config.apps.filter((name) => !next.includes(name)));
	for (const win of [...ws.windows]) if (gone.has(win.app)) ws.remove(win.id);
	const added = next.filter((name) => !ws.data.config.apps.includes(name));
	ws.data.config.apps = next;
	for (const name of added) {
		const arg = getApp(name).openAtStart;
		if (arg !== undefined) await openWindow(ws, name, arg, ctx);
	}
}

export async function newSession(from: Workspace): Promise<Workspace> {
	const config = { ...from.data.config };
	const budget = from.data.viewport.budget;
	const ws = await bootstrapWorkspace(Workspace.newSessionId(), config, {
		store: from.store,
		budget,
		cwd: config.workdir,
	});
	return ws;
}

/** Create and place a window. */
export async function openWindow(
	ws: Workspace,
	app: string,
	arg: string | undefined,
	ctx: AppCtx,
	size?: { tokens?: number; result?: boolean },
): Promise<WindowState> {
	const def = getApp(app);
	// A locked window is a singleton: a second journal is not a feature. A window
	// holding a *search* of one is not a second journal — it never grows, nothing
	// is recorded into it, and it closes like any other result — so it is allowed
	// through, and it is not locked.
	if (def.defaults.locked && !size?.result) {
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
		locked: (def.defaults.locked ?? false) && !size?.result,
		lines: [],
		state: {},
		...(size?.result ? { result: "" } : {}),
		blockHash: "",
		// A new window is the newest damage on the screen: it paints last.
		changedAt: ws.data.step + 1,
	};
	await def.open(arg ?? "", win, ctx);
	ws.insert(win);
	return win;
}

/**
 * Which window an app tool addresses, opening one if the app has none.
 *
 * Every action already opens the window its result belongs in — `read` on a
 * file the agent has never touched does not fail for want of an editor. An app
 * tool is the same kind of act, so it gets the same rule: writing a note opens
 * the notes window. Failing with "no notes window is open" would be asking the
 * agent to manage a window in order to be allowed to use it, which is the exact
 * mistake an earlier version of this harness measured badly for.
 */
/**
 * The window a *verb* addresses, which is not always the one a tool would.
 *
 * `addressee` refuses when an app has several windows open, because an app tool
 * names no object and there would be no way to tell which it meant. An app
 * driven by verbs is in the opposite position: `channels` is *expected* to hold
 * a channel list and four channels at once, and the verb names what it acts on.
 * So it says which window is its front door — `primary` on the window — and that window
 * takes the call however many others are open.
 */
async function frontDoor(ws: Workspace, app: string, ctx: AppCtx): Promise<WindowState> {
	const own = ws.windows.filter((win) => win.app === app && win.result === undefined);
	const primary = own.find((win) => win.primary === true);
	if (primary) return primary;
	const focused = ws.focused();
	if (focused && own.includes(focused)) return focused;
	if (own.length === 1) return own[0] as WindowState;
	if (!own.length) return await openWindow(ws, app, "", ctx);
	throw new Error(`several ${app} windows are open (${own.map((win) => win.id).join(", ")}) — \`focus\` one`);
}

async function addressee(ws: Workspace, app: string, ctx: AppCtx): Promise<WindowState> {
	// A search result is a window of the same app, and it is not the one a tool
	// means. `journal_find` opening a result beside the journal must not make the
	// next entry ambiguous, or land in the result.
	const primary = (win: WindowState) => win.app === app && win.result === undefined;
	const focused = ws.focused();
	if (focused && primary(focused)) return focused;
	const candidates = ws.windows.filter(primary);
	if (candidates.length === 1) return candidates[0] as WindowState;
	if (!candidates.length) return await openWindow(ws, app, "", ctx);
	throw new Error(`several ${app} windows are open (${candidates.map((win) => win.id).join(", ")}) — \`focus\` one`);
}

/**
 * Write down what something taught you, on the way out.
 *
 * `close` carries an optional note because the moment of closing is the only
 * moment the reminder can work. Afterwards the content is off the screen, and an
 * agent with no memory outside the screen has nothing left to write from — so a
 * prompt in the *result* of `close` would arrive one step too late. The
 * parameter is the prompt, and it sits where the decision is being made.
 *
 * Optional, always. Closing has to stay cheap: making the agent produce a finding
 * before it is allowed to put a file down is a tax on exactly the behaviour this
 * is trying to buy.
 */
/**
 * The windows one name stands for, most specific reading first.
 *
 * A window id, then what a window is showing, then that name's last segment,
 * then an app. So `close w4` can never be ambiguous, `close src/utils.py` closes
 * the one it names, `close utils.py` still works when only one is open, and a
 * file that happens to be called `terminal` still wins over the app.
 *
 * `kind` is reported because the caller has to treat one of these differently: a
 * bare `utils.py` matching both `src/utils.py` and `tests/utils.py` is not a
 * request to close both, it is a question the agent has to answer.
 */
function resolve(
	ws: Workspace,
	target: string,
): { kind: "id" | "title" | "leaf" | "app" | "none"; wins: WindowState[] } {
	const byId = ws.windows.find((w) => w.id === target);
	if (byId) return { kind: "id", wins: [byId] };
	const byTitle = ws.windows.find((w) => w.title === target);
	if (byTitle) return { kind: "title", wins: [byTitle] };
	const leaf = basename(target);
	const byLeaf = ws.windows.filter((w) => w.title && basename(w.title) === leaf);
	if (byLeaf.length) return { kind: "leaf", wins: byLeaf };
	const byApp = ws.windows.filter((w) => w.app === target);
	return byApp.length ? { kind: "app", wins: byApp } : { kind: "none", wins: [] };
}

async function keepNote(ws: Workspace, ctx: AppCtx, text: string, source: string): Promise<string> {
	const app = memoryApp(ws.data.config.apps);
	if (!app?.keep) return "";
	const win = await addressee(ws, app.name, ctx);
	const runCtx: RunCtx = { ws, win, env: ctx, openWindow: (app, arg, size) => openWindow(ws, app, arg, ctx, size) };
	const note = await app.keep(text, source, runCtx);
	return note ? `; ${note}` : "";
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
/**
 * The person acts on the world: the same actions the agent has, done by them.
 *
 * A person marking a task done, or closing a window, is not a message to the
 * agent — it is the world changing, and the agent finds out the way it finds
 * out about everything, by looking. So the action goes through the same door
 * as the agent's, attributed to the person, and is written into the journal
 * as theirs. What the runtime does next — wake the agent, or not — is the
 * runtime's call.
 */
export async function personActs(ws: Workspace, call: ToolCall, ctx: AppCtx): Promise<ActionResult> {
	const result = await applyAction(ws, call, { ...ctx, actor: "user" });
	recordStep(ws, ws.data.step, "", [
		{ name: call.name, arguments: call.arguments as Record<string, unknown>, note: result.note, actor: "user" },
	]);
	return result;
}

export async function applyAction(ws: Workspace, call: ToolCall, ctx: AppCtx): Promise<ActionResult> {
	const args = call.arguments as Record<string, unknown>;
	const apps = ws.data.config.apps;
	try {
		const owner = ownerOf(apps, call.name);
		if (owner) {
			const def = getApp(owner);
			// An action that picks its own window does the work and leaves the
			// result there; the note says what happened, the screen shows it.
			if (def.act) {
				try {
					const actCtx: ActCtx = {
						...ctx,
						windowFor: async (match, arg) =>
							ws.windows.find((win) => win.app === owner && match(win)) ?? (await openWindow(ws, owner, arg, ctx)),
						open: (arg) => openWindow(ws, owner, arg, ctx),
						focus: (win) => ws.focus(win.id),
					};
					return { note: await def.act(call.name, args, actCtx) };
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					return { note: `${call.name} failed: ${message}` };
				}
			}
			const win = await addressee(ws, owner, ctx);
			const runCtx: RunCtx = {
				ws,
				win,
				env: ctx,
				openWindow: (app, arg, size) => openWindow(ws, app, arg, ctx, size),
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
			case "app": {
				const name = (stringArg(args, "app") ?? "").trim();
				if (!name) throw new Error(`app takes an app name (have: ${apps.join(", ")})`);
				if (!apps.includes(name)) throw new Error(`no app '${name}' (have: ${apps.join(", ")})`);
				const def = getApp(name);
				if (!def.input) {
					const tools = (def.tools ?? []).map((tool) => tool.name).join(", ");
					throw new Error(`${name} takes no verbs — use ${tools || "its own tools"}`);
				}
				const win = await frontDoor(ws, name, ctx);
				const runCtx: RunCtx = {
					ws,
					win,
					env: ctx,
					openWindow: (app, arg, size) => openWindow(ws, app, arg, ctx, size),
				};
				try {
					// The note stands alone. A verb decides for itself which window it
					// acted on — `open #eng` lands in a new one — so prefixing the front
					// door's id would name the wrong window on most calls.
					return { note: await def.input(stringArg(args, "input") ?? "", runCtx) };
				} catch (error) {
					// An app prints its errors in its own window, the way a TUI does, so a
					// mistyped verb is visible next turn rather than only in the journal.
					const message = error instanceof Error ? error.message : String(error);
					push(win, `[error] ${message}`);
					return { note: `${win.id}: ${message}` };
				}
			}
			case "close": {
				// One verb for everything closable, resolved by what was named rather
				// than by where it lives — ⌘W, not a per-app `_close` tool. Since one
				// file, one command and one search each get a window, a name is enough:
				// there is always a window showing the thing being named.
				//
				// It also takes *several* names, and an app's name stands for all of its
				// windows — ⌘⌥W. Splitting the composites multiplied the window count by
				// ten, and a verb that can only close one of them at a time turns "I am
				// finished with this phase" into forty calls.
				// A list, or one name. Never a name that gets split: a filename may
				// contain a space and a path may contain anything, so the tool takes
				// the several-things case as several strings rather than guessing
				// where one name ends. Splitting is a parser, and a parser here is a
				// way to close the wrong file.
				const given = args.target ?? args.window;
				const named = (Array.isArray(given) ? given : [given]).map((name) => String(name ?? "").trim()).filter(Boolean);
				if (!named.length)
					throw new Error("close needs a target: a window id, what a window is showing, or an app name");
				const raw = named.join(", ");

				// The note is taken *before* anything closes, and only if it lands: an
				// agent that meant to keep something should not discover afterwards
				// that the target name was wrong and the finding went with it. One note
				// for the batch, because the batch is the thought.
				const keep = stringArg(args, "note")?.trim();
				const kept = keep ? await keepNote(ws, ctx, keep, raw) : "";

				const wanted: WindowState[] = [];
				const unknown: string[] = [];
				for (const target of named) {
					const { kind, wins } = resolve(ws, target);
					if (kind === "none") {
						unknown.push(target);
						continue;
					}
					if (kind === "leaf" && wins.length > 1) {
						const which = wins.map((w) => `${w.id} ${w.title}`).join(", ");
						throw new Error(`'${target}' could be any of ${which} — name which one${kept}`);
					}
					for (const win of wins) if (!wanted.includes(win)) wanted.push(win);
				}

				// Anything inside a window that is not a window — nothing implements this
				// any more, and it stays because an app may hold something nameable again.
				if (!wanted.length && named.length === 1) {
					for (const candidate of ws.windows) {
						const note = getApp(candidate.app).close?.(named[0] as string, candidate, ctx);
						if (note) return { note: `${candidate.id}: ${note}${kept}` };
					}
				}
				if (!wanted.length) {
					const open = ws.windows.map((w) => `${w.id} ${w.app}`).join(", ");
					throw new Error(`nothing called '${unknown.join("', '")}' is open (windows: ${open})${kept}`);
				}

				// A locked window refuses, and refusing does not stop the rest: one
				// undroppable window in a batch should not silently cost the agent the
				// close it asked for.
				const locked = wanted.filter((w) => w.locked);
				const closing = wanted.filter((w) => !w.locked);
				for (const win of closing) ws.remove(win.id);

				const also = [
					locked.length ? `${locked.map((w) => w.id).join(", ")} cannot be closed and was kept` : "",
					unknown.length ? `nothing called '${unknown.join("', '")}'` : "",
				].filter(Boolean);
				const tail = `${also.length ? `; ${also.join("; ")}` : ""}${kept}`;
				if (!closing.length) return { note: `closed nothing${tail}` };
				if (closing.length === 1) {
					const win = closing[0] as WindowState;
					const what =
						win.title && !named.includes(win.title) ? `${win.id} ${win.app} (${win.title})` : `${win.id} ${win.app}`;
					return { note: `closed ${what}${tail}` };
				}
				const apps_ = [...new Set(closing.map((w) => w.app))].join(", ");
				return { note: `closed ${closing.length} window(s) — ${closing.map((w) => w.id).join(" ")} (${apps_})${tail}` };
			}
			case "open": {
				const app = (stringArg(args, "app") ?? "").trim();
				if (!apps.includes(app)) throw new Error(`no app '${app}' (have: ${apps.join(", ")})`);
				const existing = ws.windows.filter((win) => win.app === app).length;
				const win = await openWindow(ws, app, stringArg(args, "arg"), ctx);
				// A locked app is a singleton, so this is how the agent gets one back
				// — and saying which happened matters: an empty second notes window
				// would look like the notes had been lost.
				const already = existing > 0 && win.locked;
				return { note: already ? `${win.id} ${app} is already open` : `opened ${win.id} ${app}` };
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
				return { note: `screen budget is ~${tokens} tokens (${ws.onScreen().length} window(s) fit)` };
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
 * A minority now that actions do the work directly, but the distinction still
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

/** How many recent actions the world keeps; stall detection looks at the last twenty. */
const RECENT_KEPT = 40;

function isConsequential(name: string): boolean {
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
	actions: { name: string; arguments?: Record<string, unknown>; note: string; actor?: Actor }[],
): void {
	if (!text.trim() && !actions.length) return;
	// The world's own memory of what happened, kept short: it exists to see a
	// stall, not to be a record. The journal app keeps the record.
	for (const action of actions) {
		// The stall check asks whether the *agent* keeps doing the same thing; what
		// the person did is not the agent's repetition.
		if (action.actor === "user") continue;
		ws.data.recent.push({ step, tool: action.name, args: JSON.stringify(action.arguments ?? {}), note: action.note });
	}
	if (ws.data.recent.length > RECENT_KEPT) ws.data.recent.splice(0, ws.data.recent.length - RECENT_KEPT);
	if (actions.some((action) => isConsequential(action.name))) ws.data.lastChangeStep = step;
	// Then every app that wants to know, once per window that is the app itself
	// and not a result — a search result is a snapshot of what matched when it
	// was asked for, and something that keeps growing is not a result.
	for (const win of ws.windows) {
		if (win.result !== undefined) continue;
		getApp(win.app).onStep?.(win, step, text, actions);
	}
}
