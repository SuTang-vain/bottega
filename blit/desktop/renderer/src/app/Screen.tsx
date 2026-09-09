/** The two screens: the agent's, one window one card in the order the model reads them; and the person's. */

import { Lock } from "@umwelt/ui/glyphs.tsx";
import type { Host } from "@umwelt/ui/view.ts";
import { memo } from "react";
import { WindowCard } from "./Card.tsx";
import { tokens } from "./format.ts";
import type { Drawn } from "./views.ts";

/** The way out to a browser, for a link in a window. */
const reader: Pick<Host, "openExternal"> = { openExternal: (url) => void window.blit.openExternal(url) };

/**
 * What would change a card's body. A live tick redraws only the cards whose
 * signature moved. `changedAt` is stamped only when a step begins, and the
 * person can change a window between steps, so the body itself is compared —
 * once per window, since every tick sends new objects.
 */
const signatures = new WeakMap<BlitWindow, string>();
function signature(win: BlitWindow): string {
	let sig = signatures.get(win);
	if (sig === undefined) {
		sig = JSON.stringify([win.title, win.status, win.view, win.collapsed, win.onScreen, win.data]);
		signatures.set(win, sig);
	}
	return sig;
}

function edgeText(win: BlitWindow): string | null {
	if (!win.onScreen) return "In the workspace, not in this turn's prompt";
	if (win.collapsed) return `Stood down to one line — ${win.view.total} line(s) behind it`;
	return null;
}

/** The window's contents as its app draws them, or its lines when the app projects nothing this page can draw. */
function Content({ win, view }: Drawn) {
	if (view) return <view.Window win={win} data={win.data} host={reader} />;
	const lines =
		typeof win.data === "object" && win.data !== null && "lines" in win.data
			? (win.data as { lines: string[] }).lines
			: [];
	return <pre className="plain">{lines.join("\n")}</pre>;
}

/** The content between its clip marks: how much of the window is above and below what the model read, in the prompt's words. */
const Body = memo(
	function Body({ win, view }: Drawn) {
		const clipped = win.onScreen && !win.collapsed;
		const above = clipped ? Math.max(0, win.view.from - 1) : 0;
		const below = clipped ? Math.max(0, win.view.total - win.view.to) : 0;
		return (
			<>
				{above ? <div className="clip">{`⋮ ${above} line(s) above`}</div> : null}
				<Content win={win} view={view} />
				{below ? <div className="clip">{`⋮ ${below} line(s) below`}</div> : null}
			</>
		);
	},
	(before, after) => before.view === after.view && signature(before.win) === signature(after.win),
);

function AgentCard({ win, view, step }: Drawn & { step: number }) {
	const edge = edgeText(win);
	return (
		<WindowCard
			win={win}
			view={view}
			kind="agent"
			step={step}
			trailing={
				<>
					<span className="lock" title="Locked — the agent cannot close this one">
						<Lock />
					</span>
					<span className="cost">
						{win.onScreen
							? `~${tokens(win.view.cost)}${win.fixed ? ` / ${tokens(win.fixed)} pinned` : ` / ${tokens(win.budget)}`} tok`
							: "Off screen"}
					</span>
				</>
			}
			foot={
				<div className="edge" hidden={edge === null}>
					{edge ?? ""}
				</div>
			}
		>
			<Body win={win} view={view} />
		</WindowCard>
	);
}

/** The agent's screen: what the model is looking at, drawn to read. */
export function Screen({ drawn, step }: { drawn: Drawn[]; step: number }) {
	return (
		<section className="screen">
			{drawn.map(({ win, view }) => (
				<AgentCard key={win.id} win={win} view={view} step={step} />
			))}
		</section>
	);
}

/**
 * The person's screen: the same cards, with the person's hands on them. The
 * conversation's card takes what the others leave, so the box you type into
 * stays at the bottom edge, where a chat keeps it.
 */
export function HandScreen({ drawn, host, frozen }: { drawn: Drawn[]; host: Host; frozen: boolean }) {
	const act = async (name: string, args?: Record<string, unknown>) => {
		await window.blit.act(name, args ?? {});
	};
	return (
		<div className="screen mine">
			{[...drawn]
				.sort((a, b) => Number(Boolean(a.view?.fills)) - Number(Boolean(b.view?.fills)))
				.map(({ win, view }) =>
					view?.Panel ? (
						<WindowCard key={win.id} win={win} view={view} kind="hand">
							<view.Panel win={win} data={win.data} frozen={frozen} host={host} act={act} />
						</WindowCard>
					) : null,
				)}
		</div>
	);
}
