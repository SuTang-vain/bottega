/** The agent's notes, for a person to read. */

import type { AppView } from "@umwelt/view/index.ts";

export interface Note {
	id: string;
	text: string;
	source: string;
}

export interface NotesData {
	notes: Note[];
}

export const view: AppView<NotesData> = {
	is: (data): data is NotesData =>
		typeof data === "object" && data !== null && Array.isArray((data as NotesData).notes),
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
