/** The workspace: a set of app windows and the token budget they share.
 *
 * This is the whole state of an agent. There is no message list — everything the
 * model will ever see is derived from these windows, so anything worth
 * remembering has to be *written into a window* by the agent itself.
 *
 * The logic is a tiling WM (PaperWM / niri); the geometry is not. A context is
 * one-dimensional, so there are no rows, no columns and no screen edge — a
 * window's size is simply how many **tokens** of it reach the model, and every
 * window is rendered every turn. Pressure is answered by shrinking a window and
 * then standing it down to a single line, never by hiding it.
 *
 * Persisted as one JSON file so the whole workspace can be diffed and hand-edited.
 */

import { randomBytes } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ThinkingLevel, Usage } from "@earendil-works/pi-ai";

export const WORKSPACES_DIRNAME = ".blit";

/**
 * What this store used to be called. Sessions are kept on disk and outlive a
 * rename, so a directory that already holds one keeps working — a project you
 * were mid-conversation with should not lose its windows because the tool got a
 * better name.
 */
const LEGACY_DIRNAME = ".viewport";

/**
 * How much *context* a run is meant to occupy, all in — a policy, not a limit.
 *
 * Stated as a whole context length rather than as a window budget, because that
 * is the number anyone actually reasons about ("run this at 256k") and the one
 * comparable to another agent's ceiling. What is left for windows is this minus
 * everything else in the request, which `screenFromContext` works out.
 *
 * What the model can physically hold is a different number, read from its own
 * metadata by `screenBudgetFor`; Claude Opus 5 reports a million. Spending all
 * of it is not obviously right — context costs money and latency and dilutes
 * attention, and the premise here is that a bounded screen forces choices worth
 * making. Which bound is best is empirical, and this is the knob to sweep.
 */
export const DEFAULT_CONTEXT_BUDGET = 256_000;

/**
 * Room kept for the model's own turn when nothing is known about the model.
 *
 * It is a fallback and only a fallback. Where the model's real window *is*
 * known, `screenBudgetFor` subtracts what it may emit from what it can hold,
 * and that is the only place the reply needs paying for.
 */
export const UNKNOWN_MODEL_RESERVE = 32_000;

/**
 * The window budget a context policy leaves, once the request's fixed parts are
 * paid: the system prompt and every tool schema.
 *
 * Nothing is kept back for the reply, and that is the point. This design has no
 * transcript — the model's output is thrown away at the end of the turn and
 * never enters another prompt — so prompt space set aside for output is space
 * set aside against an accumulation that cannot happen here. What output really
 * costs is room inside the *model's* window, and that is subtracted from the
 * model's window by `screenBudgetFor`, which is the bound that binds.
 *
 * The old rule took a quarter of the context, which fell hardest exactly where
 * it hurt: at 32k it spent 8,000 tokens guarding against a 32k model that does
 * not exist, and a screen asked to be small is the case the whole experiment is
 * about. `--context 32000` now means the request costs about 32,000 tokens.
 */
export function screenFromContext(contextTokens: number, overheadTokens: number): number {
	return Math.max(MIN_WINDOW_BUDGET, Math.floor(contextTokens - overheadTokens));
}

/** Window content a screen shows when nothing has worked out a real budget. */
export const DEFAULT_SCREEN_BUDGET = 200_000;

/** No visible window is rendered smaller than this, however many are open. */
export const MIN_WINDOW_BUDGET = 300;

/**
 * A safety ceiling on any single window, far above any real context window. It is
 * *not* a policy limit: a window's real bound is the screen budget, applied by
 * the allocator, so a lone editor may fill the whole context window when nothing
 * else competes for it. This only stops a pathological demand (a gigabyte file)
 * from producing an absurd buffer, and never bites in practice.
 */
export const MAX_WINDOW_BUDGET = 1_000_000;

/** What a collapsed window costs: its title bar and the one line standing in. */
const COLLAPSED_BUDGET = 40;

/**
 * The smallest budget at which a window's full form is still worth rendering.
 *
 * Supplied by the render layer rather than read from the app registry directly,
 * because `apps/` imports this module and the cycle would be real. The default
 * says "always worth it", which is what every window did before this existed.
 */
let minContentOf: (win: WindowState) => number = () => 0;

export function setMinContentSource(fn: (win: WindowState) => number): void {
	minContentOf = fn;
}

/** The ceiling on what a window may ask for, for the few that need one. */
let maxContentOf: (win: WindowState) => number = () => 0;

export function setMaxContentSource(fn: (win: WindowState) => number): void {
	maxContentOf = fn;
}

/** Hard cap on a window's scrollback, in lines. Old lines fall off the top. */
const MAX_BUFFER_LINES = 4000;

export class WorkspaceError extends Error {}

/**
 * Keep a window budget readable at the low end and sane at the high end. The high
 * end is the screen budget itself — a window can grow to fill the whole context
 * window, but not exceed it — with the safety ceiling as a backstop when no screen
 * budget is passed.
 */
export function clampBudget(tokens: number, max: number = MAX_WINDOW_BUDGET): number {
	return Math.round(Math.min(max, Math.max(MIN_WINDOW_BUDGET, tokens)));
}

/**
 * Tokens a window would need to render its whole buffer — its demand in the
 * budget water-fill. Approximate (buffer only, ignoring app chrome) and kept in
 * this module so allocation does not have to reach into rendering, plus a little
 * headroom so a window that just fits is not left one line short.*/
function demand(win: WindowState): number {
	const content = win.lines.reduce((sum, line) => sum + Math.max(1, Math.ceil((line.length + 1) / 4)), 0);
	return content + 40;
}

/** Which end of the buffer a window sticks to when new content arrives. */
export type Anchor = "top" | "bottom";

/** In what order visible windows are serialized into the prompt. */
export type Order = "stable" | "spatial";

export interface WorkspaceConfig {
	provider: string;
	model: string | null;
	/** Overrides the model's baseUrl (proxies, self-hosted endpoints). */
	baseUrl?: string | null;
	thinking?: ThinkingLevel | null;
	/** Working directory every app resolves paths and commands against. */
	workdir: string;
	/** Apps this workspace may open — the experimental control over what is reachable. */
	apps: string[];
	/**
	 * Which account each chat service speaks as, by app name → identity name.
	 *
	 * A map rather than a field per service, because a field per service is how a
	 * config type learns the names of things it should not know: `slack` today,
	 * `discord` tomorrow, and the core carrying a list of every chat app anyone
	 * ever installs. The key is the app's name, which the app already owns.
	 *
	 * The value is a *name*, never a token. The secret lives in `~/.blit/.env`
	 * under `keyVar()`, where every other credential already is — the same split
	 * `provider` uses. A token here would be a token in a file whose whole design
	 * is to be diffed and hand-edited.
	 *
	 * Per session, because identity is: one agent, one app, one token. A desktop
	 * holding four conversations at once is four sessions in one process, and a
	 * variable read from the environment cannot tell them apart.
	 */
	accounts?: Record<string, string>;
	/**
	 * Paint order: `stable` puts the least recently changed windows first,
	 * `spatial` follows the sequence.
	 */
	order: Order;
	/** Attempts pi may make on a transient provider failure before a step fails. */
	retries: number;
	/**
	 * The context length this run was asked to occupy, all in — what `--context`
	 * was set to. The screen budget is derived from it, so this is the number a
	 * sweep groups by, and recording it means a trajectory says which setting
	 * produced it instead of leaving it to be inferred from a job name.
	 */
	contextBudget?: number;
	/** Appended to the system prompt: task-specific instructions. */
	instructions?: string | null;
}

export interface WindowState {
	id: string;
	app: string;
	/** Short subtitle in the title bar: a path, a URL, a task name. */
	title: string;
	/**
	 * Effective token budget: how much of this window reaches the model this
	 * turn. It is *computed* before every render (see `allocateBudgets`), not
	 * stored — a fixed per-window budget left a workspace using a fraction of the
	 * context it was given, an editor showing 54 lines of an 800-line file and
	 * making the agent scroll for the rest. Which is spent steps, for nothing.
	 */
	budget: number;
	/**
	 * The window's share of the context budget, relative to the other visible
	 * windows. An editor weighs more than a chat because seeing a whole file is
	 * worth more than seeing the whole conversation. Only meaningful when the
	 * window is not `fixed`.
	 */
	weight: number;
	/**
	 * When set, the window keeps exactly this many tokens regardless of what else
	 * is on screen — the agent pinned it with `resize`. It stops sharing and
	 * starts taking: a large fixed window crowds out the dynamic ones, which is
	 * the cost of pinning.
	 */
	fixed: number | null;
	anchor: Anchor;
	/** Lines scrolled away from the anchor. 0 = follow the anchor. */
	scroll: number;
	/**
	 * Set by the allocator when the screen could not afford this window's full
	 * form, so it renders as one line instead. Recomputed every turn: it is a fact
	 * about this turn's budget and nothing else.
	 */
	collapsed?: boolean;
	/**
	 * The window cannot be closed and there is only ever one of it: the agent's
	 * own memory — its notes, its plan, its journal.
	 *
	 * Only that. It used to mean "and painted last, after everything else",
	 * because a log that grows every step had to be kept from pushing the work off
	 * the top. But that is what `volatile` says, and saying it twice cost the
	 * other two: notes and a plan are usually the *stillest* things on the screen,
	 * and nailing them behind every window that moved meant they could never sit
	 * in the cached prefix they had earned. Unclosable and last are different
	 * claims; a window may make either, or both.
	 */
	locked: boolean;
	/** The window's full content. Only a `budget`-sized slice ever reaches the model. */
	lines: string[];
	/** App-private state (cwd, file path, url, ...). */
	state: Record<string, unknown>;
	/**
	 * Damage tracking, borrowed from compositors. `blockHash` is a digest of the
	 * window's last rendered block and `changedAt` the step at which that digest
	 * last moved. A compositor uses damage to avoid repainting pixels; here it
	 * decides paint order, so that unchanged windows stay in a byte-identical
	 * prefix the provider can cache.
	 */
	blockHash: string;
	changedAt: number;
}

export interface WorkspaceData {
	config: WorkspaceConfig;
	/** The sequence, in order. */
	windows: WindowState[];
	/**
	 * The one bound on a screen: the total token budget shared out across
	 * everything visible. There is no second one. A count of windows used to sit
	 * beside it and was the only one that ever bit — hiding windows while 95% of
	 * the budget went unspent — because a count cannot know what a window costs.
	 */
	viewport: { budget: number };
	focus: string | null;
	step: number;
	/**
	 * Where this run's cache breakpoint sits, in characters of the rendered
	 * screen. Carried between turns on purpose: a breakpoint that moves is a
	 * breakpoint that never hits, because the entry written at one offset is not
	 * the entry the next turn asks for. See `loop.ts`.
	 */
	cacheMark?: number;
	nextWindow: number;
	/**
	 * A person is attached to this session, rather than a task handed to it once.
	 *
	 * Not a preference: it changes how often the conversation window changes, from
	 * twice in a whole run to twice every few steps, and that decides where the
	 * window should be painted. See `volatile` in `apps/index.ts`.
	 */
	interactive?: boolean;
	/** Set when the agent stops without more to do. */
}

export class Workspace {
	readonly root: string;
	readonly name: string;
	readonly dataPath: string;
	readonly usagePath: string;
	readonly fauxPath: string;
	readonly promptPath: string;
	readonly framesPath: string;
	/**
	 * Lines the person has typed here, for the editor's arrow keys.
	 *
	 * Beside the workspace, so it is per project: the workspace is derived from
	 * the working directory, and what you were saying in one repository is not
	 * what you want back in another. Kept separately from the conversation
	 * because a slash command never reaches the chat window, and `/screen` is
	 * exactly the sort of thing worth recalling with one keystroke.
	 */
	readonly historyPath: string;
	data: WorkspaceData;

	private constructor(root: string, data: WorkspaceData) {
		this.root = root;
		this.name = root.split("/").filter(Boolean).at(-1) ?? root;
		this.dataPath = join(root, "workspace.json");
		this.usagePath = join(root, "usage.jsonl");
		this.fauxPath = join(root, "faux.jsonl");
		this.promptPath = join(root, "last-prompt.txt");
		this.framesPath = join(root, "frames.jsonl");
		this.historyPath = join(root, "input-history.txt");
		this.data = data;
	}

	// -- lifecycle -----------------------------------------------------------

	/**
	 * Where every session lives: one directory per project, under the home.
	 *
	 * It used to be a `.blit/` found by walking up from the working directory the
	 * way git finds `.git`. That is right for something that belongs to a
	 * checkout, and a session does not: it is a conversation someone had, not a
	 * property of the code. Walking up also has a failure that is invisible until
	 * it bites — a project with no directory of its own inherits the first one
	 * above it, so a session started in one project quietly landed in the home
	 * directory, next to the key file that made the home directory a candidate.
	 *
	 * Under the home, keyed by the project's absolute path, is where pi and Claude
	 * Code both keep theirs, and for the same reasons: nothing to add to
	 * `.gitignore`, nothing to leak in a commit, and it still works in a directory
	 * you cannot write to.
	 */
	static projectDir(cwd: string = process.cwd()): string {
		const home = Workspace.home();
		const slug = resolve(cwd)
			.replace(/^[/\\]/, "")
			.replace(/[/\\:]/g, "-");
		return join(home, ".blit", "projects", slug);
	}

	/**
	 * Sessions for a project, newest first.
	 *
	 * By the directory's own timestamp rather than by name, because the name is a
	 * label and the question being asked is "which one was I last in".
	 */
	static sessions(cwd?: string): { id: string; root: string; at: number }[] {
		const dir = Workspace.projectDir(cwd);
		if (!existsSync(dir)) return [];
		return readdirSync(dir)
			.filter((id) => existsSync(join(dir, id, "workspace.json")))
			.map((id) => ({ id, root: join(dir, id), at: statSync(join(dir, id, "workspace.json")).mtimeMs }))
			.sort((a, b) => b.at - a.at);
	}

	/**
	 * Where the store lives, overridable.
	 *
	 * `BLIT_HOME` exists for the two callers that must not write to a person's
	 * home directory: the test suite, which would otherwise leave a project
	 * directory behind for every temporary workspace it makes — five hundred of
	 * them before this was noticed — and a container, whose home is not where its
	 * results are collected from.
	 */
	static home(): string {
		return process.env.BLIT_HOME ?? process.env.HOME ?? tmpdir();
	}

	/**
	 * Every project that has a session, as the paths they were held for.
	 *
	 * The slug is lossy — a path is encoded by replacing separators, so it cannot
	 * be decoded — so each project directory records the path it stands for. This
	 * reads those back, which is what makes a `--all` listing say where something
	 * was rather than showing a mangled name.
	 */
	static projectRoots(): string[] {
		const base = join(Workspace.home(), ".blit", "projects");
		if (!existsSync(base)) return [];
		const roots: string[] = [];
		for (const slug of readdirSync(base)) {
			const marker = join(base, slug, "project.txt");
			if (existsSync(marker)) roots.push(readFileSync(marker, "utf8").trim());
		}
		return roots.sort();
	}

	/** Throw a session away, with everything it accumulated. */
	static remove(id: string, cwd?: string): boolean {
		const project = Workspace.projectDir(cwd);
		const root = join(project, id);
		if (!existsSync(join(root, "workspace.json"))) return false;
		rmSync(root, { recursive: true, force: true });
		// The last session out takes the project with it. A directory holding
		// nothing but the note of which path it stood for is litter, and it is
		// litter in the one place a person is shown a list of their projects.
		if (!Workspace.sessions(cwd).length) rmSync(project, { recursive: true, force: true });
		return true;
	}

	/** A name for a session: when it started, which is how people look for one. */
	static newSessionId(): string {
		const now = new Date();
		const stamp = [
			String(now.getMonth() + 1).padStart(2, "0"),
			String(now.getDate()).padStart(2, "0"),
			"-",
			String(now.getHours()).padStart(2, "0"),
			String(now.getMinutes()).padStart(2, "0"),
		].join("");
		return `${stamp}-${randomBytes(2).toString("hex")}`;
	}

	/**
	 * Where workspaces used to live. Still read, never written: a session someone
	 * is in the middle of should not disappear because the storage moved.
	 */
	static legacyBaseDir(cwd: string = process.cwd()): string | undefined {
		let dir = resolve(cwd);
		for (;;) {
			for (const name of [WORKSPACES_DIRNAME, LEGACY_DIRNAME]) {
				const candidate = join(dir, name);
				if (existsSync(candidate)) return candidate;
			}
			const parent = dirname(dir);
			if (parent === dir) return undefined;
			dir = parent;
		}
	}

	static baseDir(cwd: string = process.cwd()): string {
		return Workspace.projectDir(cwd);
	}

	static create(name: string, config: WorkspaceConfig, cwd?: string): Workspace {
		const project = Workspace.projectDir(cwd);
		mkdirSync(project, { recursive: true });
		// What the slug stands for, since the slug itself cannot be decoded back
		// into a path. Written once per project rather than per session.
		const marker = join(project, "project.txt");
		if (!existsSync(marker)) writeFileSync(marker, `${resolve(cwd ?? process.cwd())}\n`);
		const root = join(project, name);
		if (existsSync(root)) throw new WorkspaceError(`workspace '${name}' already exists at ${root}`);
		mkdirSync(root, { recursive: true });
		const ws = new Workspace(root, {
			config,
			windows: [],
			viewport: { budget: DEFAULT_SCREEN_BUDGET },
			focus: null,
			step: 0,
			nextWindow: 1,
		});
		ws.save();
		return ws;
	}

	static open(name: string, cwd?: string): Workspace {
		const legacy = Workspace.legacyBaseDir(cwd);
		const inProject = join(Workspace.projectDir(cwd), name);
		const root = existsSync(join(inProject, "workspace.json")) || !legacy ? inProject : join(legacy, name);
		const path = join(root, "workspace.json");
		if (!existsSync(path)) {
			throw new WorkspaceError(`no session '${name}' for ${resolve(cwd ?? process.cwd())} — \`blit list\` shows them`);
		}
		const data = JSON.parse(readFileSync(path, "utf8")) as WorkspaceData;
		// Fields added after a workspace was created: fill them in rather than
		// letting `undefined` leak into geometry or sort keys.
		data.config.order ??= "stable";
		data.config.retries ??= 3;
		for (const win of data.windows) {
			// `dock` until 2026-08-12, when it split into `locked` and `volatile`.
			win.locked ??= (win as { dock?: boolean }).dock ?? false;
			// weight seeds from whatever fixed budget the window used to carry.
			win.weight ??= (win as { budget?: number }).budget ?? 300;
			win.fixed ??= null;
			win.blockHash ??= "";
			win.changedAt ??= 0;
		}
		return new Workspace(root, data);
	}

	static listAll(cwd?: string): Workspace[] {
		return Workspace.sessions(cwd).map((session) => Workspace.open(session.id, cwd));
	}

	save(): void {
		writeFileSync(this.dataPath, `${JSON.stringify(this.data, null, 2)}\n`);
	}

	// -- windows -------------------------------------------------------------

	get windows(): WindowState[] {
		return this.data.windows;
	}

	find(id: string): WindowState {
		const win = this.data.windows.find((w) => w.id === id);
		if (!win) {
			const known = this.data.windows.map((w) => w.id).join(", ") || "none";
			throw new WorkspaceError(`no window '${id}' (open windows: ${known})`);
		}
		return win;
	}

	/** The window an action applies to when none is named. */
	focused(): WindowState | undefined {
		const id = this.data.focus;
		return id ? this.data.windows.find((w) => w.id === id) : undefined;
	}

	/** Resolve an optional window id against the focused window. */
	target(id?: string): WindowState {
		if (id) return this.find(id);
		const win = this.focused();
		if (!win) throw new WorkspaceError("no window is focused — pass an explicit window id");
		return win;
	}

	/** Append a window immediately to the right of the focused column. */
	insert(win: WindowState): WindowState {
		const focusIndex = this.data.windows.findIndex((w) => w.id === this.data.focus);
		const at = focusIndex < 0 ? this.data.windows.length : focusIndex + 1;
		this.data.windows.splice(at, 0, win);
		this.data.nextWindow += 1;
		this.focus(win.id);
		return win;
	}

	remove(id: string): void {
		const index = this.data.windows.findIndex((w) => w.id === id);
		if (index < 0) throw new WorkspaceError(`no window '${id}'`);
		this.data.windows.splice(index, 1);
		if (this.data.focus === id) {
			const next = this.data.windows[Math.min(index, this.data.windows.length - 1)];
			this.data.focus = next?.id ?? null;
		}
	}

	newId(): string {
		return `w${this.data.nextWindow}`;
	}

	// -- viewport ------------------------------------------------------------

	/** Windows outside the sequence: always rendered, never packed. */
	get locked(): WindowState[] {
		return this.data.windows.filter((win) => win.locked);
	}

	/** Every window, in the order they opened. */
	get sequence(): WindowState[] {
		return this.data.windows;
	}

	/**
	 * Windows currently on screen: all of them.
	 *
	 * There is no fourth rung below "one line". A window manager can see how long
	 * ago something changed, which is enough to decide what to *shrink*; it cannot
	 * see whether a file still matters, so it must not decide what to drop. The
	 * agent decides that, with `close`, which is why `close` takes a list and an
	 * app's name — putting down a phase of work has to be one call, or nobody will
	 * do it.
	 *
	 * The one thing that does need a ceiling is a window that grows without the
	 * agent choosing to grow it: the journal appends on every step whatever the
	 * agent does. That is `maxContent`, applied to its demand, and it is the
	 * opposite end of the same rule as `minContent` rather than a new mechanism.
	 */
	onScreen(): WindowState[] {
		return this.sequence;
	}

	/**
	 * Focus a window: the agent's way of saying *this one*.
	 *
	 * Nothing has to be scrolled to, because nothing is off screen for reasons of
	 * position any more. What it does do is bring a window back from standing
	 * down, and that is the only signal that can: a collapsed window renders one
	 * line, so its render hash stops changing, and anything keyed on *damage*
	 * would leave it collapsed forever while its own line promised the way back.
	 * Every syscall focuses the window its result landed in, so "the agent acted
	 * on it" is exactly this call.
	 */
	focus(id: string): void {
		this.data.focus = id;
		const win = this.data.windows.find((w) => w.id === id);
		if (win) {
			win.collapsed = false;
		}
	}

	/**
	 * Share the context budget across the visible windows, writing each one's
	 * effective `budget`. Called before every render, so the numbers on the
	 * title bars are always the ones actually in force.
	 *
	 * Fixed windows take their fixed amount off the top; the rest is divided
	 * among the dynamic windows in proportion to weight, each capped at what it can
	 * actually use and floored so none is unreadably small. A lone editor is *meant*
	 * to fill the screen — that is the point, not a hazard — so the only ceiling is
	 * the context window itself: the same window is small when the screen is crowded
	 * and as large as the whole budget when nothing else competes.
	 */
	allocateBudgets(): void {
		const visible = this.onScreen();
		const fixed = visible.filter((win) => win.fixed != null);
		const dynamic = visible.filter((win) => win.fixed == null);
		// The screen budget is every window's real ceiling: none can render more
		// than the whole context window holds.
		const screen = this.data.viewport.budget;

		for (const win of fixed) win.budget = clampBudget(win.fixed ?? MIN_WINDOW_BUDGET, screen);
		const spent = fixed.reduce((sum, win) => sum + win.budget, 0);
		let pool = Math.max(0, this.data.viewport.budget - spent);

		// Water-filling: hand out the pool in proportion to weight, but never more
		// than a window can actually use — a three-line chat does not need an
		// editor's worth of tokens, and the surplus should fill the editor. Cap at
		// demand, return the overflow, repeat until nobody wants more.
		// Demand, with a ceiling for the windows that grow on their own. Water-filling
		// caps a share at what a window can use, so a window whose content grows every
		// step asks for more every step and — on a screen with room to spare — gets
		// it, forever.
		const want = new Map(
			dynamic.map((win) => {
				const ceiling = maxContentOf(win);
				const asked = Math.max(MIN_WINDOW_BUDGET, demand(win));
				return [win.id, ceiling > 0 ? Math.min(asked, ceiling) : asked];
			}),
		);
		const budget = new Map(dynamic.map((win) => [win.id, 0]));
		let active = [...dynamic];
		while (pool > 1 && active.length) {
			const totalWeight = active.reduce((sum, win) => sum + Math.max(1, win.weight), 0);
			let handedOut = 0;
			const next: WindowState[] = [];
			for (const win of active) {
				const share = (pool * Math.max(1, win.weight)) / totalWeight;
				const current = budget.get(win.id) ?? 0;
				const ceiling = want.get(win.id) ?? MIN_WINDOW_BUDGET;
				const take = Math.min(share, ceiling - current);
				budget.set(win.id, current + take);
				handedOut += take;
				if (current + take < ceiling - 1) next.push(win);
			}
			pool -= handedOut;
			// No progress (everyone capped) — stop rather than spin.
			if (handedOut < 1) break;
			active = next;
		}
		// Collapse rather than starve — and decided on the *share*, before the floor.
		//
		// Water-filling alone has one move when the screen cannot hold everything:
		// make everyone smaller. Past a point that is the wrong move — six files at
		// a sixth of a budget each is six slivers, none of them readable, at the
		// same price as three whole ones. The floor that guarantees every window
		// something was papering over this: it kept handing out 300 tokens to
		// windows that needed 3000, which is not "something", it is a tease.
		//
		// So a window whose share cannot reach the minimum its app calls useful
		// stands down to one line, and what it frees is shared out again. Least
		// recently changed first, so the window being worked on is the last to go:
		// the same locality the paint order runs on.
		// Standing down is *sticky*, and that is a cache decision rather than a
		// display one. Decided afresh every render, a window that stood down under
		// pressure springs back open the moment a neighbour closes — rewriting text
		// the model has already been shown, in a window it never touched. Reuse is
		// prefix-only, so everything painted behind it pays for that. A collapsed
		// window comes back when the *agent* returns to it and not before: a window
		// that changed is the hot one, sorted to the end of the paint order, where
		// rewriting it costs nothing behind it.
		//
		// This is the terminal's sticky folding lifted a level. The terminal needed
		// it because it was the one big window; every window needs it once every file
		// and every command is one.
		const share = (win: WindowState) => budget.get(win.id) ?? 0;
		let spare = 0;
		for (const win of dynamic) {
			if (!win.collapsed) continue;
			spare += Math.max(0, share(win) - COLLAPSED_BUDGET);
			budget.set(win.id, COLLAPSED_BUDGET);
		}
		// Only a *starved* window stands down. A window that got everything it
		// asked for is not starved however small that was: a two-line file needs
		// forty tokens, and collapsing it because forty is under some minimum would
		// hide a file that was rendering perfectly well. The bar to clear is
		// whichever is smaller — what it wants, or what its app calls useful.
		const floorFor = (win: WindowState) => Math.min(minContentOf(win), want.get(win.id) ?? 0);
		// Never the focused window. It is the one the agent just asked for by name,
		// and standing it down is how "`focus w6` to bring it back" became a lie —
		// focusing cleared the flag and the very same allocation set it again. If
		// the screen cannot fit it even with everything else stood down, it renders
		// starved rather than hidden: a sliver of what was asked for beats a line
		// about what was not.
		const candidates = dynamic
			.filter((win) => win.id !== this.data.focus && minContentOf(win) > 0 && share(win) < floorFor(win))
			.sort((a, b) => a.changedAt - b.changedAt);
		for (const win of candidates) {
			if (share(win) + spare >= floorFor(win)) {
				// It fits once the freed budget is counted, so nothing more stands down.
				break;
			}
			win.collapsed = true;
			spare += Math.max(0, share(win) - COLLAPSED_BUDGET);
			budget.set(win.id, COLLAPSED_BUDGET);
		}
		if (spare > 0) {
			const survivors = dynamic.filter((win) => !win.collapsed);
			const totalW = survivors.reduce((sum, win) => sum + Math.max(1, win.weight), 0) || 1;
			for (const win of survivors) {
				budget.set(win.id, share(win) + (spare * Math.max(1, win.weight)) / totalW);
			}
		}
		for (const win of dynamic) {
			win.budget = win.collapsed ? COLLAPSED_BUDGET : clampBudget(budget.get(win.id) ?? MIN_WINDOW_BUDGET, screen);
		}

		// Off-screen windows keep a nominal budget so their title bars read sanely
		// if inspected directly; they render nothing until visible.
		for (const win of this.data.windows) {
			if (!visible.includes(win)) win.budget = clampBudget(win.weight);
		}
	}

	// -- usage ---------------------------------------------------------------

	/** What was typed here before, oldest first. */
	inputHistory(): string[] {
		if (!existsSync(this.historyPath)) return [];
		return readFileSync(this.historyPath, "utf8")
			.split("\n")
			.filter((line) => line.trim());
	}

	rememberInput(line: string): void {
		appendFileSync(this.historyPath, `${line.replace(/\n/g, " ")}\n`);
	}

	recordUsage(usage: Usage): void {
		appendFileSync(this.usagePath, `${JSON.stringify({ step: this.data.step, ...usage })}\n`);
	}

	totalUsage(): Usage | undefined {
		if (!existsSync(this.usagePath)) return undefined;
		const rows = readFileSync(this.usagePath, "utf8")
			.split("\n")
			.filter((line) => line.trim())
			.map((line) => JSON.parse(line) as Usage);
		if (!rows.length) return undefined;
		return rows.reduce((sum, u) => ({
			input: sum.input + u.input,
			output: sum.output + u.output,
			cacheRead: sum.cacheRead + u.cacheRead,
			cacheWrite: sum.cacheWrite + u.cacheWrite,
			totalTokens: sum.totalTokens + u.totalTokens,
			cost: {
				input: sum.cost.input + u.cost.input,
				output: sum.cost.output + u.cost.output,
				cacheRead: sum.cost.cacheRead + u.cost.cacheRead,
				cacheWrite: sum.cost.cacheWrite + u.cost.cacheWrite,
				total: sum.cost.total + u.cost.total,
			},
		}));
	}

	// -- trajectory ----------------------------------------------------------

	appendFrame(frame: unknown): void {
		appendFileSync(this.framesPath, `${JSON.stringify(frame)}\n`);
	}

	frames<T>(): T[] {
		if (!existsSync(this.framesPath)) return [];
		return readFileSync(this.framesPath, "utf8")
			.split("\n")
			.filter((line) => line.trim())
			.map((line) => JSON.parse(line) as T);
	}

	/**
	 * The last completed step, without loading the rest of the trajectory.
	 *
	 * Frames carry every window, so the file is not cheap to parse whole, and a
	 * front end that only wants "what did it just write" should not have to.
	 */
	lastFrame<T>(): T | null {
		if (!existsSync(this.framesPath)) return null;
		const text = readFileSync(this.framesPath, "utf8");
		let end = text.length;
		while (end > 0 && (text[end - 1] === "\n" || text[end - 1] === "\r")) end -= 1;
		if (end === 0) return null;
		const start = text.lastIndexOf("\n", end - 1) + 1;
		const line = text.slice(start, end).trim();
		if (!line) return null;
		return JSON.parse(line) as T;
	}

	// -- faux script queue ---------------------------------------------------

	/** Enqueue one scripted turn for the offline `faux` provider. */
	pushScript(script: string): void {
		appendFileSync(this.fauxPath, `${JSON.stringify(script)}\n`);
	}

	/** Pop the next scripted turn, if any. */
	shiftScript(): string | undefined {
		if (!existsSync(this.fauxPath)) return undefined;
		const lines = readFileSync(this.fauxPath, "utf8")
			.split("\n")
			.filter((line) => line.trim());
		const first = lines.shift();
		if (first === undefined) return undefined;
		writeFileSync(this.fauxPath, lines.map((line) => `${line}\n`).join(""));
		return JSON.parse(first) as string;
	}
}

// -- buffer helpers -----------------------------------------------------------

/**
 * Append text (possibly multi-line) to a window's buffer, capped at the top.
 *
 * Nothing is wrapped or clipped: there is no screen width to clip against, and
 * a long line simply costs more of the window's token budget than a short one.
 */
export function push(win: WindowState, text: string): void {
	for (const raw of text.split("\n")) win.lines.push(raw.replace(/\t/g, "    "));
	if (win.lines.length > MAX_BUFFER_LINES) {
		win.lines.splice(0, win.lines.length - MAX_BUFFER_LINES);
	}
	// New content should be visible: a window that was scrolled back stays put,
	// one that was following its anchor keeps following.
	if (win.anchor === "bottom" && win.scroll === 0) win.scroll = 0;
}

/** Replace a window's whole buffer (editor reopening a file, browser navigating). */
export function replaceBuffer(win: WindowState, text: string): void {
	win.lines = [];
	win.scroll = 0;
	push(win, text);
}
