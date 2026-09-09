/** A tracker, for a person: read on the agent's screen, and worked on the person's when the app offers that.
 *
 * `Window` is what every tracker draws. `Panel` is for a tracker whose list
 * lives in this app — the board — and so is reachable nowhere else; a tracker
 * over Linear leaves it out, since the person's side of Linear is Linear.
 * Both are drawn with the kit every page here is drawn with, so a box to tick
 * on the board is the box to tick anywhere else. The panel calls the app's
 * verbs by name — `${win.app}_add` — so it serves whichever tracker takes it.
 */

import { IconButton } from "@umwelt/ui/Button.tsx";
import { Tick } from "@umwelt/ui/Checkbox.tsx";
import { TextInput } from "@umwelt/ui/Field.tsx";
import { Close } from "@umwelt/ui/glyphs.tsx";
import { Tag } from "@umwelt/ui/Tag.tsx";
import type { Act, PanelProps, WindowProps } from "@umwelt/ui/view.ts";
import { useEffect, useRef, useState } from "react";
import { type Item, MARK, type TrackerData } from "./model.ts";
import "./view.css";

/** One item the person can work: tick it, reword it, take it off. */
function Row({ item, app, frozen, act }: { item: Item; app: string; frozen: boolean; act: Act }) {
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
	const commit = () => {
		setEditing(false);
		const next = text.trim();
		if (next && next !== item.text) void act(`${app}_edit`, { id: item.id, text: next });
		else setText(item.text);
	};
	return (
		<div className={`tracker-row is-${item.status}`}>
			<Tick
				label={done ? `Reopen ${item.text}` : `Mark ${item.text} done`}
				title={done ? "Reopen" : "Done"}
				checked={done}
				disabled={frozen || gone}
				onChange={() => void act(`${app}_set`, { id: item.id, status: done ? "todo" : "done" })}
			/>
			{editing ? (
				<TextInput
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
					<span className="tracker-words">
						{item.text}
						{item.status === "doing" ? <Tag>doing</Tag> : null}
						{item.by === "user" ? <Tag tone="accent">user</Tag> : null}
					</span>
					{(done || gone) && item.note ? (
						<span className="tracker-note">{item.note}</span>
					) : item.acceptance ? (
						<span className="tracker-note">{`check: ${item.acceptance}`}</span>
					) : null}
				</button>
			)}
			<IconButton
				title="Remove"
				className="tracker-x"
				disabled={frozen}
				onClick={() => void act(`${app}_remove`, { id: item.id })}
			>
				<Close />
			</IconButton>
		</div>
	);
}

export function Panel({ win, data, act, frozen }: PanelProps<TrackerData>) {
	const [draft, setDraft] = useState("");
	const add = () => {
		const text = draft.trim();
		if (!text) return;
		setDraft("");
		void act(`${win.app}_add`, { text });
	};
	return (
		<div className="tracker-work">
			{data.items.map((item) => (
				<Row key={item.id} item={item} app={win.app} frozen={frozen} act={act} />
			))}
			<div className="tracker-row tracker-add">
				<span className="tracker-blank" />
				<TextInput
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

export function Window({ data }: WindowProps<TrackerData>) {
	if (!data.items.length) return <div className="stub">Nothing planned</div>;
	return (
		<div className="tracker">
			{data.items.map((item) => (
				<div className={`tracker-item ${item.status}`} key={item.id}>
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
