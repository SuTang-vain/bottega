/** The agent's notes, for a person to read. */

import type { AppView } from "@umwelt/view/index.ts";
import "./view.css";
import { isNotesData, type NotesData } from "./shape.ts";

export const view: AppView<NotesData> = {
	is: isNotesData,
	Window({ data }) {
		if (!data.notes.length) return <div className="stub">Nothing noted yet</div>;
		return (
			<div className="notes">
				{data.notes.map((note) => (
					<div className="note-row" key={note.id}>
						<span className="id">{note.id}</span>
						<span>
							{note.text}
							{note.source ? <span className="src">{`  — ${note.source}`}</span> : null}
						</span>
					</div>
				))}
			</div>
		);
	},
};
