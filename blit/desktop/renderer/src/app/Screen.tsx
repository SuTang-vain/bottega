/** The screen: one window, one card, in the order the model reads them. */

import { Lock } from "@umwelt/ui/glyphs.tsx";
import { memo, useState } from "react";
import { appLabel, useShelf } from "../state.ts";
import { tokens } from "./format.ts";
import { viewFor } from "./views.ts";

/** What would change a card's body. A live tick redraws only the cards whose signature moved. */
function signature(win: BlitWindow): string {
	return JSON.stringify([win.title, win.status, win.view, win.collapsed, win.onScreen, win.data]);
}

function edgeText(win: BlitWindow): string | null {
	if (!win.onScreen) return "In the workspace, not in this turn's prompt";
	if (win.collapsed) return `Stood down to one line — ${win.view.total} line(s) behind it`;
	const shown = Math.max(0, win.view.to - win.view.from + 1);
	if (shown >= win.view.total) return null;
	return `${shown} of ${win.view.total} line(s) in the prompt · lines ${win.view.from}–${win.view.to}`;
}

/** The window's contents as its app draws them, or its lines when the app projects nothing this page can draw. */
function Body({ win }: { win: BlitWindow }) {
	const view = viewFor(win.app, win.data);
	if (view) return <view.Window win={win} data={win.data} />;
	const lines =
		typeof win.data === "object" && win.data !== null && "lines" in win.data
			? (win.data as { lines: string[] }).lines
			: [];
	return <pre className="plain">{lines.join("\n")}</pre>;
}

const CardBody = memo(
	function CardBody({ win }: { win: BlitWindow }) {
		return (
			<div className="body">
				<Body win={win} />
			</div>
		);
	},
	(before, after) => signature(before.win) === signature(after.win),
);

function Card({ win, step }: { win: BlitWindow; step: number }) {
	const [shut, setShut] = useState(false);
	const shelf = useShelf();
	const label = appLabel(shelf, win.app);
	const edge = edgeText(win);
	const classes = [
		"win",
		shut ? "shut" : "",
		win.locked ? "locked" : "",
		win.onScreen ? "" : "offscreen",
		win.changedAt === step && step > 0 ? "fresh" : "",
	]
		.filter(Boolean)
		.join(" ");
	return (
		<article
			className={classes}
			id={`win-${win.id}`}
			style={{ "--app": `var(--${win.app}, var(--ink3))` } as React.CSSProperties}
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: folding a card is a mouse convenience in a pane you watch */}
			<header title="Click to fold" onClick={() => setShut((was) => !was)}>
				<span className="app">{label}</span>
				{/* A window named after its app is named once. */}
				{win.title === label ? null : <span className="title">{win.title}</span>}
				<span className="holding">{win.title === win.status ? "" : win.status}</span>
				<span className="lock" title="Locked — the agent cannot close this one">
					<Lock />
				</span>
				<span className="cost">
					{win.onScreen
						? `~${tokens(win.view.cost)}${win.fixed ? ` / ${tokens(win.fixed)} pinned` : ` / ${tokens(win.budget)}`} tok`
						: "Off screen"}
				</span>
			</header>
			<CardBody win={win} />
			<div className="edge" hidden={edge === null}>
				{edge ?? ""}
			</div>
		</article>
	);
}

export function Screen({ windows, step }: { windows: BlitWindow[]; step: number }) {
	return (
		<section className="screen">
			{windows.map((win) => (
				<Card key={win.id} win={win} step={step} />
			))}
		</section>
	);
}
