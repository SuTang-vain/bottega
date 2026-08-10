/** Per-step frames: what the screen looked like, and what the agent did to it.
 *
 * A frame is captured *before* the actions are applied, so it is literally what
 * the model was looking at when it decided. Replaying frames in order therefore
 * animates the workspace the way the agent experienced it: this screen, this
 * decision, the next screen.
 *
 * Geometry is recorded for every window, on-screen or not, because the whole
 * point is to see windows leave and re-enter the context.
 */

import { getApp } from "./apps/index.ts";
import { estimateTokens, slice } from "./render.ts";
import type { Workspace } from "./workspace.ts";

export interface FrameWindow {
	id: string;
	app: string;
	title: string;
	/** The window's declared token budget. */
	budget: number;
	/** What it actually spent this turn. */
	cost: number;
	/** Position in the sequence, 0-based; -1 for docked windows. */
	column: number;
	onScreen: boolean;
	pinned: boolean;
	dock: boolean;
	focused: boolean;
	/** Total lines in the buffer, versus the visible range. */
	buffered: number;
	from: number;
	to: number;
	/** Visible content — only for windows that are actually in the prompt. */
	lines: string[];
	/** What this window contributed to this turn's prompt. */
	tokens: number;
	/** Its share when budgets are divided — the flex weight. */
	weight: number;
	/** Pinned to a size by `resize`, or null when it shares. */
	fixed: number | null;
	/** The step at which this window's rendered block last moved. */
	changedAt: number;
	/**
	 * What the app is holding, in its own terms — the editor's open regions, the
	 * terminal's command count, the tasks still open. The geometry says how big a
	 * window is; this says what is *in* it, which is the part a person watching
	 * the run actually wants to follow.
	 */
	holding: string;
}

export interface FrameAction {
	name: string;
	arguments: Record<string, unknown>;
	note: string;
}

export interface Frame {
	step: number;
	at: number;
	viewport: { left: number; budget: number };
	windows: FrameWindow[];
	promptTokens: number;
	systemTokens: number;
	thinking: string;
	text: string;
	actions: FrameAction[];
	/** Windows repainted since the previous prompt. */
	damaged: string[];
	reusablePrefixTokens: number;
	reusablePrefixShare: number;
	usage?: { input: number; output: number; cacheRead: number; cost: number };
}

/** Snapshot the current screen. `step` is the step this screen led to. */
export function captureFrame(
	ws: Workspace,
	step: number,
): Omit<Frame, "thinking" | "text" | "actions" | "usage" | "damaged" | "reusablePrefixTokens" | "reusablePrefixShare"> {
	ws.allocateBudgets();
	const onScreen = new Set(ws.onScreen().map((w) => w.id));
	const windows: FrameWindow[] = ws.windows.map((win) => {
		const view = slice(win);
		// Must match `composited()`: docked windows are always in the prompt.
		const rendered = onScreen.has(win.id) || win.pinned || win.dock;
		const app = getApp(win.app);
		const status = app.status(win);
		return {
			id: win.id,
			app: win.app,
			title: win.title || (status !== win.title ? status : ""),
			budget: win.budget,
			cost: rendered ? view.cost : 0,
			column: win.dock ? -1 : ws.sequence.findIndex((w) => w.id === win.id),
			onScreen: rendered,
			pinned: win.pinned,
			dock: win.dock,
			focused: ws.data.focus === win.id,
			buffered: view.total,
			from: view.from,
			to: view.to,
			lines: rendered ? view.lines : [],
			tokens: rendered ? estimateTokens(view.lines.join("\n")) : 0,
			weight: win.weight,
			fixed: win.fixed,
			changedAt: win.changedAt,
			holding: status,
		};
	});
	return {
		step,
		at: Date.now(),
		viewport: { ...ws.data.viewport },
		windows,
		promptTokens: 0,
		systemTokens: 0,
	};
}
