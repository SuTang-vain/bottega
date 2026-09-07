/** How an app draws its window for a person.
 *
 * Core's contract gives an app two projections: `body`, the window as the
 * model reads it, and `snapshot`, the same state as structure a front end can
 * draw. This is the third: what to draw from that structure, as React. It is
 * a separate package because core knows nothing of React and a runtime with
 * no screen — the command line, the pi extension — never loads it.
 *
 * Two components, one required. `Window` draws the window on the agent's
 * screen: read-only, the shape of what the model is looking at. `Panel`, when
 * an app has one, draws it on the person's screen: the same state, with the
 * person's own hands on it — and what they do goes through `act`, which is
 * the same door the agent's actions go through.
 */

import type { ComponentType } from "react";

/** The slice of a window's lines that reached the model, and what it cost. */
export interface WindowView {
	from: number;
	to: number;
	total: number;
	cost: number;
}

/** What a view is told about its window, beyond the app's own snapshot. */
export interface WindowFace {
	id: string;
	app: string;
	title: string;
	status: string;
	locked: boolean;
	collapsed: boolean;
	onScreen: boolean;
	view: WindowView;
}

/** The person acts on an app: an action by name, as the agent would call it. Answers with the note. */
export type Act = (name: string, args?: Record<string, unknown>) => Promise<void>;

export interface WindowProps<Data> {
	win: WindowFace;
	data: Data;
}

export interface PanelProps<Data> extends WindowProps<Data> {
	act: Act;
	/** A past frame is being looked at: nothing here can be changed. */
	frozen: boolean;
}

export interface AppView<Data = unknown> {
	/** Says whether a snapshot is this app's shape; anything else is drawn as lines. */
	is(data: unknown): data is Data;
	/** The window on the agent's screen: what the model is looking at, drawn for a person. */
	Window: ComponentType<WindowProps<Data>>;
	/** The window on the person's screen, with their hands on it. Absent, the app has no person-side. */
	Panel?: ComponentType<PanelProps<Data>>;
}
