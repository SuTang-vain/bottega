/** The app registry.
 *
 * An app owns a window. It decides three things, and the window manager decides
 * nothing about any of them:
 *
 * - **what the window looks like inside** — `chrome` (fixed lines under the
 *   title bar: a tab bar, a breadcrumb) and the scrollable buffer below it.
 *   The WM hands the app a `rows` × `cols` budget; how the app spends it is the
 *   app's own design problem, and it does not have to imitate a human GUI.
 * - **what you can do to it** — the tools it contributes. These deliberately do
 *   *not* take the object as a parameter: the object is whatever the UI says is
 *   current (the focused window, its current tab, its selected entry). Whether
 *   a model can hold that state in its head is the thing being tested.
 * - **what it does with them** — `run`.
 *
 * An app may contribute tools, or it may declare `verbs` and take free text
 * through the single `app` action — `app(channels, "open #eng")` — the way every
 * program on the machine is reached through one `sh`. The second kind is the one
 * that can be installed at runtime: its whole surface is a line in a catalog, so
 * adding it does not rewrite the tool schemas that every cached prefix sits
 * behind. The apps built in here predate that and still own tools; anything
 * shipped separately should not.
 */

import { isAbsolute, relative, resolve } from "node:path";
import type { Tool } from "@earendil-works/pi-ai";
import { setMaxContentSource, setMinContentSource } from "./layout.ts";
import { type Anchor, type WindowState, Workspace } from "./workspace.ts";

class AppError extends Error {}

/** Who is acting on the world: the agent, or the person it works for. */
export type Actor = "agent" | "user";

export interface AppCtx {
	workdir: string;
	/** Who is acting. Absent, the agent: a person's action says so. */
	actor?: Actor;
}

/**
 * What an action that chooses its own window is given: the environment, and
 * the ways to reach a window of its app. `read` lands in the editor for that
 * file, `grep` in a window holding that question, `sh` in a fresh terminal —
 * the app decides, and the agent never names a window to work in.
 */
export interface ActCtx extends AppCtx {
	/** The window of this app matching `match`, or a new one opened with `arg`. */
	windowFor(match: (win: WindowState) => boolean, arg?: string): Promise<WindowState>;
	/** A new window of this app, always. */
	open(arg?: string): Promise<WindowState>;
	focus(win: WindowState): void;
}

/** A path as the agent wrote it, resolved against the working directory. */
export function resolvePath(ctx: AppCtx, path: string): string {
	return isAbsolute(path) ? path : resolve(ctx.workdir, path);
}

/** Shorten an absolute path against the working directory, for a title or a listing. */
export function relativeTo(workdir: string, path: string): string {
	const rel = relative(workdir, path);
	return rel && !rel.startsWith("..") ? rel : path;
}

/**
 * A size a person reads rather than counts. One spelling for every app that
 * shows one — two spellings of one number is two chances for them to disagree
 * about what a kilobyte is.
 */
export function human(size: number): string {
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

/** The slice of a window's buffer the model was shown this turn, for a snapshot to mark. */
export interface SnapshotView {
	from: number;
	to: number;
	total: number;
	cost: number;
}

/** How many lines a snapshot hands a front end at most; the rest is counted, not sent. */
export const SNAPSHOT_LINES = 2000;

/** The last `limit` lines, and how many came before them. */
export function tailOf(lines: string[], limit = SNAPSHOT_LINES): { lines: string[]; dropped: number } {
	if (lines.length <= limit) return { lines, dropped: 0 };
	return { lines: lines.slice(-limit), dropped: lines.length - limit };
}

/** One action of a step, as apps are told about it. */
export interface StepAction {
	name: string;
	arguments?: Record<string, unknown>;
	note: string;
	/** Absent, the agent's. A person's action is recorded as theirs. */
	actor?: Actor;
}

/** One thing said in the conversation with the person, by either side. */
export interface Turn {
	/** `m12`: the twelfth turn. Stable, so a reply can name it. */
	id: string;
	/** The step it was said at; 0 before the run began. */
	step: number;
	who: "user" | "agent";
	text: string;
	/** Unix seconds, when known. */
	at?: number;
}

/**
 * The conversation with the person, as the app holding it exposes it.
 *
 * Core does not know which app the person talks through — a local log, a
 * direct message on some service, something not written yet — only that one
 * enabled app holds the conversation, and that it can do three things: put the
 * person's words where the agent will read them, say whether an action was
 * the agent speaking, and hand over the transcript to whatever shows it.
 */
export interface Conversation {
	/** How speaking is spelled, for the prompt: `` `app(chat, "post …")` ``. */
	speak: string;
	/** The person said something: keep it, and show it where the agent reads. */
	hear(ws: Workspace, text: string, step: number): void;
	/** Whether an action is the agent speaking to the person. */
	said(action: Pick<StepAction, "name" | "arguments">): boolean;
	/** Everything said so far. */
	turns(ws: Workspace): Turn[];
}

/** What an app tool gets: the workspace, its own window, and the environment. */
export interface RunCtx {
	ws: Workspace;
	win: WindowState;
	env: AppCtx;
	/**
	 * Hand an object to another app by opening a window for it — how `files`
	 * reaches the `editor`. Injected by the dispatcher, which owns placement.
	 */
	openWindow(app: string, arg?: string, size?: { tokens?: number; result?: boolean }): Promise<WindowState>;
}

export interface AppDef {
	name: string;
	/** One line for the system prompt's app catalog: what the app is, said to the model. */
	summary: string;
	/** The app's name for a person: `Editor`, `Slack`. Absent, the id with its first letter up. */
	label?: string;
	/** What the app is, said to a person choosing whether a chat has it. */
	about?: string;
	/**
	 * How this window behaves in the layout.
	 *
	 * `volatile` marks a window whose next change is not predicted by its last
	 * one — a log that grows on every action, a notepad written whenever the agent
	 * learns something. Paint order is otherwise least-recently-changed first,
	 * which is a guess that what has been still will stay still; for these windows
	 * the guess is wrong in the expensive direction, because it promotes them to
	 * the front exactly as they come due to change, and a window that changes
	 * throws away everything painted behind it.
	 *
	 * The last place is not free real estate, which is what makes this a judgement
	 * rather than a default: a window at the end is re-written whenever *anything*
	 * ahead of it changes, so it only belongs there if it was going to be
	 * re-written anyway. Measured over 1,134 recorded turns, the journal, notes
	 * and tasks belong there (+5 points of prefix reuse against the journal
	 * alone), the conversation does not (−8), and the terminal — 55% of a typical
	 * screen, written once per command — is a disaster there (−26). The script
	 * that says so is `bench/terminal_bench/order_sim.py`.
	 *
	 * `minContent` is the smallest budget at which the full form still says
	 * something. Below it the window collapses to `collapsed()` rather than
	 * starving — six files at a sixth of a budget each is six slivers, none of
	 * which can be read, at full price. Omitted means "always worth rendering".
	 */
	defaults: {
		budget: number;
		anchor: Anchor;
		/**
		 * The window cannot be closed and there is only ever one of it — the agent's
		 * own memory. It says nothing about where that window is painted, which is
		 * `volatile` and a separate question with a separate answer: of the four
		 * locked windows, three are painted last and the conversation is not.
		 */
		locked?: boolean;
		/**
		 * `"interactive"` is the same claim, conditional on a person being attached:
		 * see the conversation, whose change rate is a fact about how the session is
		 * being *run* rather than about the app. Handed a task and left alone it
		 * changes twice in a whole run; talked to, it changes twice every few steps.
		 * Measured on the same runs with a person's half put back, the crossover is
		 * around one message every six steps, which a real conversation is well
		 * inside.
		 */
		volatile?: boolean | "interactive";
		minContent?: number;
		/**
		 * The largest budget worth giving this window, however much is going spare.
		 *
		 * The other end of the same rule as `minContent`, and it exists for one kind
		 * of window: the sort that grows without the agent choosing to grow it. The
		 * journal appends on every step whatever the agent does, so on a 219K screen
		 * against a 10K demand the water-fill hands it everything it asks for
		 * forever, and a log crowds out the work it is a log of. A file window needs
		 * no such ceiling — it is as big as the file the agent asked to see, and the
		 * agent closes it when it is done.
		 */
		maxContent?: number;
	};
	/** Fill in a freshly created window (title, buffer, state). */
	open(arg: string, win: WindowState, ctx: AppCtx): Promise<void> | void;
	/**
	 * One line standing in for the whole window when the budget cannot afford it.
	 *
	 * The rung between "rendered" and "gone". A window manager that can only
	 * shrink has one move under pressure and it is the wrong one: everything gets
	 * smaller together until nothing is legible, and the screen costs the same as
	 * before. This is `min-content` and `visibility: collapse`, which flexbox has
	 * and this layout did not.
	 *
	 * It must say what is behind it and how to get it back, because from the
	 * agent's side a collapsed window is indistinguishable from a lost one.
	 */
	collapsed?(win: WindowState): string;
	/** Short status for the title bar (cwd, path, tab count, ...). */
	status(win: WindowState): string;
	/**
	 * Fixed lines under the title bar, outside the scroll region: the app's own
	 * chrome. They spend the window's row budget like any other line.
	 */
	chrome?(win: WindowState): string[];
	/**
	 * Fully own the window's body, given its now-known `budget`. When present, the
	 * app lays out everything below the title bar itself and the generic
	 * chrome-plus-single-buffer path is bypassed — this is how the editor shows
	 * several files at once, each with its own share of the budget, instead of one
	 * privileged file and a sliver of the rest. Called at render time.
	 */
	body?(win: WindowState): string[];
	/**
	 * Close one thing *inside* this window — a file in the editor, a note. Return
	 * a note when `target` was this app's, `undefined` when it was not, so the
	 * dispatcher can keep asking the other windows.
	 *
	 * `close` is one verb for everything closable, the way ⌘W closes whatever is
	 * in front of you rather than asking which window it lives in.
	 *
	 * It is only ever about *rendering*: a closed file is still on disk, a closed
	 * window can be opened again. Anything an app can lose for good — forgetting a
	 * note — is a different operation and needs its own tool, however convenient it
	 * would be to spell it the same way.
	 */
	close?(target: string, win: WindowState, ctx: AppCtx): string | undefined;
	/** Tools this app contributes, named `<app>_<verb>`. */
	tools?: Tool[];
	run?(name: string, args: Record<string, unknown>, ctx: RunCtx): Promise<string> | string;
	/**
	 * Tools whose result lands in a window the action chooses, rather than in
	 * the app's front door: the editor for *that* file, a terminal of its own for
	 * *this* command. An app has `act` or `run`, by which kind its tools are.
	 */
	act?(name: string, args: Record<string, unknown>, ctx: ActCtx): Promise<string> | string;
	/**
	 * Told after every step, once per window of this app that is not a result:
	 * what the model said and what it did. The journal keeps a log of it; an
	 * app that shows the live state of something has no use for it.
	 */
	onStep?(win: WindowState, step: number, text: string, actions: StepAction[]): void;
	/**
	 * The window for a person: the same state that `body` projects for the
	 * model, projected as structure a front end can draw — a file with its
	 * regions, a command with its exit code, a plan with its tasks. Bounded, as
	 * a screen is. Without it a front end draws the window's lines as text.
	 */
	snapshot?(win: WindowState, view: SnapshotView, ws?: Workspace): unknown;

	/**
	 * A window's state as a recording keeps it, when that is more than
	 * `state` — the chat window carries the conversation, which lives in a log
	 * rather than in the window. Absent, the state is recorded as it is.
	 */
	record?(win: WindowState, ws: Workspace): Record<string, unknown>;
	/**
	 * The window every run opens at the start, as the argument to `open`.
	 * Absent, the app opens nothing until the agent does.
	 */
	openAtStart?: string;
	/** A paragraph the system prompt carries while this app is enabled. */
	guidance?: string;
	/** Set on the app the person and the agent talk through. See `Conversation`. */
	conversation?: Conversation;
	/**
	 * Set on the app that keeps findings: `close(note=…)` lands here, and core
	 * offers that parameter only when some enabled app can take it. Returns
	 * what to tell the agent, as `run` would.
	 */
	keep?(text: string, source: string, ctx: RunCtx): Promise<string> | string;
	/**
	 * `verb <args> — what it does` lines, listed under the app in the catalog.
	 *
	 * An app with these is driven by the one `app` action rather than by tools of
	 * its own, and that is what makes it *installable*: a tool set that changes
	 * underneath a session changes the system prompt, the tool schemas and every
	 * cached prefix behind them, while a verb is a string in a catalog. An app
	 * that can be added at runtime cannot afford to own a tool.
	 */
	verbs?: string[];
	/**
	 * Run one of them. Gets the same context an app tool does — the workspace, the
	 * window the verb addresses, and the means to open more — because an app with
	 * several windows (`channels` has one per channel) has to place them itself.
	 */
	input?(text: string, ctx: RunCtx): Promise<string> | string;
}

/**
 * The apps this process knows. Registered by whoever assembles a runtime, not
 * built in: core defines what an app is and owns none. A runtime installs the
 * standard set from `@umwelt/apps`, or its own, before it opens a workspace.
 */
const REGISTRY = new Map<string, AppDef>();

/** Make apps available to every workspace in this process. Registering a name twice replaces it. */
export function registerApps(...defs: AppDef[]): void {
	for (const def of defs) REGISTRY.set(def.name, def);
}

/** The names of every registered app, in registration order. */
export function knownApps(): string[] {
	return [...REGISTRY.keys()];
}

/**
 * The apps a workspace may open. All of them, normally: an action opens whatever
 * window its result belongs in, so an app that is not enabled is a capability
 * the agent silently does not have.
 */
// The allocator decides who collapses, but the minimum belongs to the app, and
// `layout` cannot import `apps` without a cycle. The registry closes the loop:
// it is the one module that knows every app and what each says it needs.
setMinContentSource((win) => getApp(win.app).defaults.minContent ?? 0);
setMaxContentSource((win) => getApp(win.app).defaults.maxContent ?? 0);

export function getApp(name: string): AppDef {
	const app = REGISTRY.get(name);
	if (!app) {
		const known = knownApps();
		throw new AppError(
			`unknown app '${name}' (${known.length ? `available: ${known.join(", ")}` : "no apps are registered"})`,
		);
	}
	return app;
}

/** The app definitions a workspace is allowed to use, in catalog order. */
export function enabledApps(names: string[]): AppDef[] {
	return names.map(getApp);
}

/** Split a typed input into its verb and the rest (which may be multi-line). */
export function splitVerb(text: string): { verb: string; rest: string } {
	const trimmed = text.replace(/^\s+/, "");
	const brk = trimmed.search(/[\s\n]/);
	if (brk < 0) return { verb: trimmed, rest: "" };
	return { verb: trimmed.slice(0, brk), rest: trimmed.slice(brk + 1).replace(/^[ \t]+/, "") };
}

/**
 * The window a search's results belong in: one per query, reused when repeated.
 *
 * Marked as a result so the app's own tools keep addressing the real window —
 * the journal keeps recording into the journal, a `post` keeps speaking into
 * the conversation — and so nothing appends to what is meant to be a snapshot.
 */
export async function result(ctx: RunCtx, app: string, title: string, key: string): Promise<WindowState> {
	const found = ctx.ws.windows.find((win) => win.app === app && win.result === key);
	const win = found ?? (await ctx.openWindow(app, "", { result: true }));
	win.result = key;
	win.title = title;
	return win;
}

/** Read a window's app-private state field. */
export function stateString(win: WindowState, key: string, fallback = ""): string {
	const value = win.state[key];
	return typeof value === "string" ? value : fallback;
}

export function stateNumber(win: WindowState, key: string, fallback = 0): number {
	const value = win.state[key];
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/**
 * A window's own store for one key, created on first use.
 *
 * `win.state` is `Record<string, unknown>` because the window manager has no
 * business knowing what an app keeps there, which left every app writing the
 * same eight lines: read the key, check the shape, install a default, cast. Five
 * apps had five copies, each with its own idea of what a workspace saved by an
 * older build might contain.
 *
 * The `make` argument is what makes this safe to share: an app says what shape it
 * expects, so a value saved by a previous version that no longer matches is
 * replaced rather than cast over and crashed on later.
 */
export function appState<T>(win: WindowState, key: string, make: () => T, valid?: (value: unknown) => boolean): T {
	const current = win.state[key];
	const ok = valid ? valid(current) : current !== undefined && current !== null;
	if (!ok) win.state[key] = make() as unknown;
	return win.state[key] as T;
}

export { takeWithin } from "./render.ts";
// Everything an app may reach of core comes through this module: the window it
// draws into, the buffer helpers the render understands, and the store a
// workspace lives in, which is where an app with an account asks for its key. An app that imports anything else of core is
// coupled to how core happens to be built this week.
export { keyVar, type Store } from "./store.ts";

/**
 * Where an app keeps what belongs to the project rather than to one session:
 * the directory every session of this working directory shares in the store.
 * A board the person and the agent both work on outlives the chat it was
 * started in, so it lives here, not in `workspace.json`.
 */
export function projectDirOf(ws: Workspace): string {
	return Workspace.projectDir(ws.store, ws.data.config.workdir);
}
export { type Anchor, push, replaceBuffer, type WindowState, type Workspace } from "./workspace.ts";
