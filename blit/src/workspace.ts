/** The workspace: an unbounded sequence of app windows, plus a viewport.
 *
 * This is the whole state of an agent. There is no message list — everything the
 * model will ever see is derived from these windows, so anything worth
 * remembering has to be *written into a window* by the agent itself.
 *
 * The logic is a scrollable tiling WM (PaperWM / niri); the geometry is not.
 * A context is one-dimensional, so there are no rows, no columns and no screen
 * edge — a window's size is simply how many **tokens** of it reach the model:
 *
 *   docked:   [scratch]                  always last, cannot be closed
 *   pinned:   [chat]                     always rendered, wherever it sits
 *   sequence: w1  w2 ┆ w3  w4 ┆ w5  w6   ordered, unbounded
 *                    └ fits in ┘         windows are packed from `left` until
 *                     budget            the screen's token budget is spent
 *
 * Windows outside that run cost nothing but keep their full state (scrollback,
 * open tabs, selection) and can be scrolled back in at any time.
 *
 * Persisted as one JSON file so the whole workspace can be diffed and hand-edited.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ThinkingLevel, Usage } from "@earendil-works/pi-ai";

export const WORKSPACES_DIRNAME = ".viewport";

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
 * Room kept for the model's own turn — text and thinking — inside the context
 * policy. Proportional at small settings, because a fixed 32k reserve out of a
 * 16k context would leave nothing to look at.
 */
const OUTPUT_RESERVE = 32_000;

/**
 * The window budget a context policy leaves, once the request's fixed parts are
 * paid: the system prompt, every tool schema, and room for the reply.
 */
export function screenFromContext(contextTokens: number, overheadTokens: number): number {
	const reserve = Math.min(OUTPUT_RESERVE, Math.floor(contextTokens * 0.25));
	return Math.max(MIN_WINDOW_BUDGET, Math.floor(contextTokens - overheadTokens - reserve));
}

/** Window content a screen shows when nothing has worked out a real budget. */
export const DEFAULT_SCREEN_BUDGET = 200_000;

/**
 * How many sequence windows are shown at once by default.
 *
 * This cap used to be the only defence against starvation — with one editor
 * window holding every file, five slots was a generous screen. One window per
 * file, command and search changed the unit, and it was raised to sixteen on the
 * theory that what was left for it to do was bound the *floor*: every on-screen
 * window costs a title bar and a collapsed line even when it can afford nothing.
 *
 * Measured over 1084 real screens, that theory was wrong in both directions. Not
 * one window ever collapsed — a screen budget of 219K against a typical demand of
 * 10K means the pressure the ladder exists for never arrives — while 59 screens
 * had between one and eight windows pushed off entirely, holding commands the
 * agent had run and might still need. So the only constraint actually biting was
 * a count, applied while 95% of the budget sat unused, and it was hiding things
 * for no saving at all.
 *
 * The real bounds are the ones that respond to what is on the screen: the budget
 * water-fill sizes what fits, the collapse ladder degrades what does not, and the
 * terminal retires its own fortieth-oldest command. This number is now only a
 * backstop against a pathological run, and never reached in a normal one.
 */
export const DEFAULT_SLOTS = 64;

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
	/** Pinned windows render regardless of where the viewport is. */
	pinned: boolean;
	/**
	 * Set by the allocator when the screen could not afford this window's full
	 * form, so it renders as one line instead. Recomputed every turn: it is a fact
	 * about this turn's budget and nothing else.
	 */
	collapsed?: boolean;
	/**
	 * Docked windows are not part of the sequence at all: always rendered, always
	 * last, and `close` refuses them. For a window whose whole job is retention,
	 * competing for screen space against the work is a competition it loses.
	 */
	dock: boolean;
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
	 * `left` is where the on-screen run of the sequence starts; `budget` is the
	 * total token budget shared out across everything visible; `slots` caps how
	 * many sequence windows are shown at once, so no one window is starved when
	 * many are open.
	 */
	viewport: { left: number; budget: number; slots: number };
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
	/** Set when the agent yields with `done`. */
	finished: boolean;
}

export class Workspace {
	readonly root: string;
	readonly name: string;
	readonly dataPath: string;
	readonly usagePath: string;
	readonly fauxPath: string;
	readonly promptPath: string;
	readonly framesPath: string;
	data: WorkspaceData;

	private constructor(root: string, data: WorkspaceData) {
		this.root = root;
		this.name = root.split("/").filter(Boolean).at(-1) ?? root;
		this.dataPath = join(root, "workspace.json");
		this.usagePath = join(root, "usage.jsonl");
		this.fauxPath = join(root, "faux.jsonl");
		this.promptPath = join(root, "last-prompt.txt");
		this.framesPath = join(root, "frames.jsonl");
		this.data = data;
	}

	// -- lifecycle -----------------------------------------------------------

	/**
	 * Where workspaces live, found by walking up from `cwd` the way git finds
	 * `.git`. Without this, running the same command one directory deeper opens a
	 * different, empty store — and says only that the workspace does not exist.
	 */
	static baseDir(cwd: string = process.cwd()): string {
		let dir = resolve(cwd);
		for (;;) {
			const candidate = join(dir, WORKSPACES_DIRNAME);
			if (existsSync(candidate)) return candidate;
			const parent = dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
		return join(resolve(cwd), WORKSPACES_DIRNAME);
	}

	static create(name: string, config: WorkspaceConfig, cwd?: string): Workspace {
		const root = join(Workspace.baseDir(cwd), name);
		if (existsSync(root)) throw new WorkspaceError(`workspace '${name}' already exists at ${root}`);
		mkdirSync(root, { recursive: true });
		const ws = new Workspace(root, {
			config,
			windows: [],
			viewport: { left: 0, budget: DEFAULT_SCREEN_BUDGET, slots: DEFAULT_SLOTS },
			focus: null,
			step: 0,
			nextWindow: 1,
			finished: false,
		});
		ws.save();
		return ws;
	}

	static open(name: string, cwd?: string): Workspace {
		const root = join(Workspace.baseDir(cwd), name);
		const path = join(root, "workspace.json");
		if (!existsSync(path)) {
			throw new WorkspaceError(
				`workspace '${name}' not found under ${Workspace.baseDir(cwd)} (create it with \`viewport new ${name} ...\`)`,
			);
		}
		const data = JSON.parse(readFileSync(path, "utf8")) as WorkspaceData;
		// Fields added after a workspace was created: fill them in rather than
		// letting `undefined` leak into geometry or sort keys.
		data.config.order ??= "stable";
		data.config.retries ??= 3;
		data.viewport.slots ??= DEFAULT_SLOTS;
		for (const win of data.windows) {
			win.dock ??= false;
			// weight seeds from whatever fixed budget the window used to carry.
			win.weight ??= (win as { budget?: number }).budget ?? 300;
			win.fixed ??= null;
			win.blockHash ??= "";
			win.changedAt ??= 0;
		}
		return new Workspace(root, data);
	}

	static listAll(cwd?: string): Workspace[] {
		const base = Workspace.baseDir(cwd);
		if (!existsSync(base)) return [];
		return readdirSync(base)
			.sort()
			.filter((name) => existsSync(join(base, name, "workspace.json")))
			.map((name) => Workspace.open(name, cwd));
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
		this.clampViewport();
	}

	newId(): string {
		return `w${this.data.nextWindow}`;
	}

	// -- viewport ------------------------------------------------------------

	/** Windows outside the sequence: always rendered, never packed. */
	get docked(): WindowState[] {
		return this.data.windows.filter((win) => win.dock);
	}

	/** Windows in the sequence, in order. */
	get sequence(): WindowState[] {
		return this.data.windows.filter((win) => !win.dock);
	}

	/**
	 * Windows currently on screen: up to `slots` of the sequence, from `left`,
	 * plus any pinned window that sits earlier.
	 *
	 * By count, not by budget — the budget is shared out across whatever is
	 * visible (see `allocateBudgets`), so it cannot also decide what is visible
	 * without chasing its own tail. A tiling WM shows a fixed number of columns
	 * and lets them share the width; this is that, with tokens for width.
	 */
	onScreen(): WindowState[] {
		const seq = this.sequence;
		if (!seq.length) return [];
		const start = Math.min(Math.max(0, this.data.viewport.left), Math.max(0, seq.length - 1));
		const run = seq.slice(start, start + Math.max(1, this.data.viewport.slots));
		// A pinned window earlier in the sequence stays on screen too.
		const pinnedBefore = seq.slice(0, start).filter((win) => win.pinned);
		return [...pinnedBefore, ...run];
	}

	/** Focus a window, scrolling the sequence until it is on screen. */
	focus(id: string): void {
		const index = this.sequence.findIndex((w) => w.id === id);
		this.data.focus = id;
		// Coming back to a window is what brings it back from standing down. Nothing
		// else does: a collapsed window renders one line, so its render hash stops
		// changing, and anything keyed on *damage* would leave it collapsed forever —
		// while its own one line promises the way back. Every syscall focuses the
		// window it landed in, so "the agent acted on it" is exactly this call.
		const win = this.data.windows.find((w) => w.id === id);
		if (win) win.collapsed = false;
		if (index < 0) return; // docked windows are always visible
		if (index < this.data.viewport.left) {
			this.data.viewport.left = index;
		} else if (!this.onScreen().some((win) => win.id === id)) {
			this.data.viewport.left = index;
		}
		this.clampViewport();
	}

	scrollStrip(by: number): void {
		this.data.viewport.left += by;
		this.clampViewport();
	}

	clampViewport(): void {
		const max = Math.max(0, this.sequence.length - 1);
		this.data.viewport.left = Math.min(max, Math.max(0, this.data.viewport.left));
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
		const onScreen = new Set(this.onScreen().map((w) => w.id));
		const visible = this.data.windows.filter((win) => win.dock || win.pinned || onScreen.has(win.id));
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
		const want = new Map(dynamic.map((win) => [win.id, Math.max(MIN_WINDOW_BUDGET, demand(win))]));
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
			win.budget = win.collapsed
				? COLLAPSED_BUDGET
				: clampBudget(budget.get(win.id) ?? MIN_WINDOW_BUDGET, screen);
		}

		// Off-screen windows keep a nominal budget so their title bars read sanely
		// if inspected directly; they render nothing until visible.
		for (const win of this.data.windows) {
			if (!visible.includes(win)) win.budget = clampBudget(win.weight);
		}
	}

	// -- usage ---------------------------------------------------------------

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
