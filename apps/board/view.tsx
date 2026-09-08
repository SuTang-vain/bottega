/** The board, for a person: read on the agent's screen, worked on the person's.
 *
 * The panel is this app's, not the tracker's. A tracker over Linear would
 * have no panel here: the person's side of Linear is Linear. This list lives
 * in this app, so this is the only place a person can reach it, and it has
 * to be reachable.
 */

import { type Item, MARK } from "@umwelt/tracker/model.ts";
import type { AppView } from "@umwelt/view/index.ts";
import { useEffect, useRef, useState } from "react";
import { type BoardData, isBoardData } from "./shape.ts";
import "./view.css";

/** One item the person can work: tick it, reword it, take it off. */
function Row({ item, frozen, act, app }: { item: Item; frozen: boolean; act: (input: string) => void; app: string }) {
	const [editing, setEditing] = useState(false);
	const [text, setText] = useState(item.text);
	const field = useRef<HTMLInputElement>(null);
	// Editing is entered by a click on the text, so the field takes the focus
	// the click gave: nothing here grabs it from anywhere else.
	useEffect(() => {
		if (editing) field.current?.select();
	}, [editing]);
	const done = item.status === "done";
	const gone = item.status === "dropped";
	const toggle = () => act(done ? `reopen ${item.id}` : `done ${item.id}`);
	const commit = () => {
		setEditing(false);
		const next = text.trim();
		if (next && next !== item.text) act(`edit ${item.id} "${next.replace(/"/g, "'")}"`);
		else setText(item.text);
	};
	return (
		<div className={`tracker-item is-${item.status}`}>
			<button
				type="button"
				className={`tracker-tick${done ? " on" : ""}`}
				title={done ? "Reopen" : "Done"}
				disabled={frozen || gone}
				onClick={toggle}
				aria-label={done ? `Reopen ${item.text}` : `Mark ${item.text} done`}
			>
				{done ? "✓" : ""}
			</button>
			{editing ? (
				<input
					ref={field}
					className="tracker-edit"
					value={text}
					onChange={(event) => setText(event.target.value)}
					onBlur={commit}
					onKeyDown={(event) => {
						if (event.key === "Enter") commit();
						if (event.key === "Escape") {
							setText(item.text);
							setEditing(false);
						}
					}}
				/>
			) : (
				<button
					type="button"
					className="tracker-text"
					title={frozen ? undefined : "Click to edit"}
					disabled={frozen}
					onClick={() => setEditing(true)}
				>
					{item.text}
					{item.status === "doing" ? <span className="tracker-tag">doing</span> : null}
					{item.by === "user" ? <span className="tracker-tag">user</span> : null}
					{(item.status === "done" || item.status === "dropped") && item.note ? (
						<span className="tracker-note">{item.note}</span>
					) : item.acceptance ? (
						<span className="tracker-note">{`check: ${item.acceptance}`}</span>
					) : null}
				</button>
			)}
			<button
				type="button"
				className="tracker-x"
				title="Remove"
				disabled={frozen}
				onClick={() => act(`remove ${item.id}`)}
				aria-label={`Remove ${item.text}`}
			>
				×
			</button>
			<span hidden>{app}</span>
		</div>
	);
}

function Panel({
	win,
	data,
	act,
	frozen,
}: {
	win: { app: string };
	data: BoardData;
	act: (name: string, args?: Record<string, unknown>) => Promise<void>;
	frozen: boolean;
}) {
	const [draft, setDraft] = useState("");
	const run = (input: string) => void act("app", { app: win.app, input });
	const add = () => {
		const text = draft.trim();
		if (!text) return;
		setDraft("");
		run(`add "${text.replace(/"/g, "'")}"`);
	};
	return (
		<div className="tracker">
			{data.items.map((item) => (
				<Row key={item.id} item={item} frozen={frozen} act={run} app={win.app} />
			))}
			<div className="tracker-item tracker-add">
				<span className="tracker-tick blank" />
				<input
					className="tracker-edit"
					placeholder={frozen ? "" : "Add an item and press Enter"}
					value={draft}
					disabled={frozen}
					onChange={(event) => setDraft(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter") add();
					}}
				/>
			</div>
		</div>
	);
}

function Window({ data }: { data: BoardData }) {
	if (!data.items.length) return <div className="stub">Nothing on the board</div>;
	return (
		<div className="board">
			{data.items.map((item) => (
				<div className={`board-item ${item.status}`} key={item.id}>
					<span className="mark">{MARK[item.status]}</span>
					<span className="what">
						<span className="text">{item.text}</span>
						{(item.status === "done" || item.status === "dropped") && item.note ? (
							<span className="outcome">{item.note}</span>
						) : item.acceptance ? (
							<span className="acceptance">{item.acceptance}</span>
						) : null}
					</span>
				</div>
			))}
		</div>
	);
}

export const view: AppView<BoardData> = { is: isBoardData, Window, Panel };
