/** What the notes app's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

export interface Note {
	id: string;
	text: string;
	source: string;
}

export interface NotesData {
	notes: Note[];
}

export const isNotesData = (data: unknown): data is NotesData =>
	typeof data === "object" && data !== null && Array.isArray((data as NotesData).notes);
