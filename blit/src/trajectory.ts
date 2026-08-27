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
import { localBackend } from "./apps/channels/local.ts";
import { conversation } from "./conversation.ts";
import { composited, estimateTokens, paintOrder, slice } from "./render.ts";
import type { Workspace } from "./workspace.ts";

export interface FrameWindow {
	id: string;
	app: string;
	title: string;
	/** The window's declared token budget. */
	budget: number;
	/** What it actually spent this turn. */
	cost: number;
	/** Position in the order the windows opened, 0-based. */
	column: number;
	/** Position in the *prompt*, 0-based — the paint order for this turn. */
	paint: number;
	onScreen: boolean;
	locked: boolean;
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
	/** Stood down to one line this turn. */
	collapsed?: boolean;
	/**
	 * The app's own state, and the window's full buffer.
	 *
	 * `lines` is only the slice that reached the model, because that is what a
	 * prompt reconstruction needs. A GUI drawing the window *as that app* needs
	 * what the window holds — the file, the command, the plan — and which of it
	 * was off-screen. Older frames omit these; the reader then has only the slice.
	 */
	state?: Record<string, unknown>;
	buffer?: string[];
}

export interface FrameAction {
	name: string;
	arguments: Record<string, unknown>;
	note: string;
}

export interface Frame {
	step: number;
	at: number;
	viewport: { budget: number };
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
	// Where each window actually landed in the prompt this turn. Recomputed here
	// rather than stored, exactly as the renderer does it.
	const painted = new Map(
		paintOrder(ws, composited(ws), ws.data.config.order ?? "stable").map((win, index) => [win.id, index]),
	);
	const windows: FrameWindow[] = ws.windows.map((win) => {
		const view = slice(win);
		// Must match `composited()`: every window is in the prompt.
		const rendered = onScreen.has(win.id);
		const app = getApp(win.app);
		const status = app.status(win);
		return {
			id: win.id,
			app: win.app,
			title: win.title || (status !== win.title ? status : ""),
			budget: win.budget,
			cost: rendered ? view.cost : 0,
			column: ws.sequence.findIndex((w) => w.id === win.id),
			paint: painted.get(win.id) ?? -1,
			onScreen: rendered,
			locked: win.locked,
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
			collapsed: Boolean(win.collapsed),
			// The conversation goes back in, for this window only.
			//
			// It left window state so that `workspace.json` — rewritten whole on
			// every save — would stop carrying it. A frame is the opposite kind of
			// file: an append-only archive whose job is that a recorded step can be
			// reconstructed exactly, and one that cannot show what was said is a
			// recording of a conversation with the conversation missing. It is also
			// not what makes these files big; the buffers are, and an editor holding
			// a whole file dwarfs anything anybody typed.
			state:
				win.app === localBackend.name
					? { ...structuredClone(win.state), turns: conversation(ws) }
					: structuredClone(win.state),
			buffer: [...win.lines],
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
