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

/** Tokens of window content a screen shows by default. */
export const DEFAULT_SCREEN_BUDGET = 3000;

/** Hard cap on a window's scrollback, in lines. Old lines fall off the top. */
const MAX_BUFFER_LINES = 4000;

export class WorkspaceError extends Error {}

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
	/** Appended to the system prompt: task-specific instructions. */
	instructions?: string | null;
}

export interface WindowState {
	id: string;
	app: string;
	/** Short subtitle in the title bar: a path, a URL, a task name. */
	title: string;
	/**
	 * How much of this window reaches the model, in tokens.
	 *
	 * Not rows, and not characters. The context is a one-dimensional sequence,
	 * so the only real constraint on a window is how much of the budget it
	 * spends; a line of code and a line of prose are not the same size, and
	 * pretending they are (a "20-row window") makes the budget meaningless.
	 */
	budget: number;
	anchor: Anchor;
	/** Lines scrolled away from the anchor. 0 = follow the anchor. */
	scroll: number;
	/** Pinned windows render regardless of where the viewport is. */
	pinned: boolean;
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
	/** A sliding window over the sequence: from `left`, for as many tokens as fit. */
	viewport: { left: number; budget: number };
	focus: string | null;
	step: number;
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
			viewport: { left: 0, budget: DEFAULT_SCREEN_BUDGET },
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
		for (const win of data.windows) {
			win.dock ??= false;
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
	 * Windows currently on screen: packed from `left` until the budget is spent.
	 *
	 * Packing uses each window's declared `budget`, not what it happens to render
	 * this turn, so what fits does not flicker as content changes — the same
	 * reason a tiling WM packs by column width rather than by how full a window
	 * looks. At least one window always fits, however big it is.
	 */
	onScreen(): WindowState[] {
		const seq = this.sequence;
		const start = Math.min(Math.max(0, this.data.viewport.left), Math.max(0, seq.length - 1));
		const pinnedElsewhere = seq
			.filter((win, i) => win.pinned && i < start)
			.reduce((sum, win) => sum + win.budget, 0);
		let left = Math.max(0, this.data.viewport.budget - this.dockedBudget() - pinnedElsewhere);
		const out: WindowState[] = [];
		for (let i = start; i < seq.length; i += 1) {
			const win = seq[i] as WindowState;
			if (out.length && win.budget > left) break;
			out.push(win);
			left -= win.budget;
		}
		return out;
	}

	private dockedBudget(): number {
		return this.docked.reduce((sum, win) => sum + win.budget, 0);
	}

	/** Focus a window, scrolling the sequence until it is on screen. */
	focus(id: string): void {
		const index = this.sequence.findIndex((w) => w.id === id);
		this.data.focus = id;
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
