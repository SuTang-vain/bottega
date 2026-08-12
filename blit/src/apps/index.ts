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
 * Apps may also accept free-text `input` instead of tools, which is how the
 * older TUI-shaped apps (shell, web, notes) work.
 */

import type { Tool } from "@earendil-works/pi-ai";
import type { Anchor, WindowState, Workspace } from "../workspace.ts";
import { chat } from "./chat.ts";
import { editor } from "./editor.ts";
import { files } from "./files.ts";
import { journal } from "./journal.ts";
import { notes_app } from "./notes.ts";
import { tasks } from "./tasks.ts";
import { terminal } from "./terminal.ts";

export class AppError extends Error {}

export interface AppCtx {
	workdir: string;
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
	/** One line for the system prompt's app catalog. */
	summary: string;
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
	/** `verb <args> — what it does` lines, for apps driven by free text. */
	verbs?: string[];
	input?(text: string, win: WindowState, ctx: AppCtx): Promise<string> | string;
}

const REGISTRY: Record<string, AppDef> = {
	chat,
	files,
	editor,
	terminal,
	notes: notes_app,
	tasks,
	journal,
};

/**
 * The apps a workspace may open. All of them, normally: a syscall opens whatever
 * window its result belongs in, so an app that is not enabled is a capability
 * the agent silently does not have.
 */
export const DEFAULT_APPS = ["chat", "files", "editor", "terminal", "notes", "tasks", "journal"];

export const ALL_APPS = Object.keys(REGISTRY);

export function getApp(name: string): AppDef {
	const app = REGISTRY[name];
	if (!app) throw new AppError(`unknown app '${name}' (available: ${ALL_APPS.join(", ")})`);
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
 * the journal keeps recording into the journal, `chat_send` keeps speaking into
 * the conversation — and so nothing appends to what is meant to be a snapshot.
 */
export async function result(ctx: RunCtx, app: string, title: string, key: string): Promise<WindowState> {
	const found = ctx.ws.windows.find((win) => win.app === app && win.state.resultKey === key);
	const win = found ?? (await ctx.openWindow(app, "", { result: true }));
	win.state.result = true;
	win.state.resultKey = key;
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
