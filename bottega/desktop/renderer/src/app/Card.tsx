/** One kind of card on both screens.
 *
 * The agent's screen draws a window to be read; the person's draws the same
 * window with their hands in it. Two cards that look alike and answer a click
 * differently is a page with two rules, so there is one card: it folds from
 * its header, names its app once, and is tinted with the app's own hue. What
 * differs — the readout in the header, what fills the body, the line under it
 * — is handed in.
 */

import type { AppView } from "@bottega/ui/view.ts";
import { type ReactNode, useState } from "react";
import { appLabel, useShelf } from "../state.ts";

export function WindowCard({
	win,
	view,
	kind,
	step,
	trailing,
	foot,
	children,
}: {
	win: BottegaWindow;
	view: AppView<unknown> | null;
	/** `agent`: what the model is looking at. `hand`: the person's own, never off screen and not costed. */
	kind: "agent" | "hand";
	/** The step on screen, for saying which windows were just repainted. */
	step?: number;
	/** The rest of the header, after the title and the status. */
	trailing?: ReactNode;
	/** The line under the body. */
	foot?: ReactNode;
	children: ReactNode;
}) {
	const [shut, setShut] = useState(false);
	const label = appLabel(useShelf(), win.app);
	const classes = [
		"win",
		kind === "hand" ? "hand" : "",
		kind === "hand" && view?.fills ? "fills" : "",
		shut ? "shut" : "",
		kind === "agent" && win.locked ? "locked" : "",
		kind === "agent" && !win.onScreen ? "offscreen" : "",
		kind === "agent" && step !== undefined && step > 0 && win.changedAt === step ? "fresh" : "",
	]
		.filter(Boolean)
		.join(" ");
	return (
		<article
			className={classes}
			id={`${kind === "hand" ? "hand" : "win"}-${win.id}`}
			style={{ "--app": `var(--${win.app}, var(--ink3))` } as React.CSSProperties}
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: folding a card is a mouse convenience */}
			<header title="Click to fold" onClick={() => setShut((was) => !was)}>
				<span className="app">{label}</span>
				{/* A window named after its app is named once. */}
				{win.title === label ? null : <span className="title">{win.title}</span>}
				<span className="holding">{win.title === win.status ? "" : win.status}</span>
				{trailing}
			</header>
			<div className="body">{children}</div>
			{foot}
		</article>
	);
}
