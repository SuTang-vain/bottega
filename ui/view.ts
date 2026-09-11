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

import { type ComponentType, useRef } from "react";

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

/** Is buffer line `index` (0-based) in the slice that reached the model? */
export function inView(view: WindowView, index: number, collapsed: boolean): boolean {
	if (collapsed) return false;
	return index >= view.from - 1 && index < view.to;
}

/** The person acts on an app: an action by name, as the agent would call it. */
export type Act = (name: string, args?: Record<string, unknown>) => Promise<void>;

/**
 * What the runtime lends a panel beyond its own window: the things only the
 * runtime knows or can do. Speaking is here rather than in `act` because it is
 * the conversation role — the runtime may treat a leading `/` as its own
 * command — and what the agent is doing right now is the runtime's to say.
 */
export interface Host {
	/** Speak to the conversation as the person. */
	say(text: string): void;
	/** What the agent is doing now, in the runtime's words, or nothing. */
	busy: { verb: string; detail: string } | null;
	/** The runtime's asides — "the agent stopped without saying anything" — each placed after the n-th turn. */
	notes: { id: string; text: string; after: number }[];
	/** Stop the agent's current turn. */
	interrupt(): void;
	/** Open a link outside the app. */
	openExternal(url: string): void;
}

export interface WindowProps<Data> {
	win: WindowFace;
	data: Data;
	/** The way out to a browser: a window is read-only, but a link in it still opens. */
	host: Pick<Host, "openExternal">;
}

export interface PanelProps<Data> extends WindowProps<Data> {
	act: Act;
	host: Host;
}

export interface AppView<Data = unknown> {
	/** Says whether a snapshot is this app's shape; anything else is drawn as lines. */
	is(data: unknown): data is Data;
	/** The window on the agent's screen: what the model is looking at, drawn for a person. */
	Window: ComponentType<WindowProps<Data>>;
	/** The window on the person's screen, with their hands on it. Absent, the app has no person-side. */
	Panel?: ComponentType<PanelProps<Data>>;
	/** The panel takes the room the others leave, and needs no title of its own: the conversation does. */
	fills?: boolean;
}

/**
 * The same value for as long as it says the same thing. The state arrives whole
 * from the runtime on every tick, so anything derived from it is a new object
 * each time; this hands back the last one while `same` says nothing moved, so
 * a memo downstream can trust the identity.
 */
export function useSame<T>(value: T, same: (before: T, after: T) => boolean): T {
	const kept = useRef(value);
	if (kept.current !== value && !same(kept.current, value)) kept.current = value;
	return kept.current;
}
