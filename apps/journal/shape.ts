/** What the journal app's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

export interface JournalEntry {
	id: string;
	step: number;
	tool: string;
	args: string;
	note: string;
	actor?: "user";
}

export interface JournalData {
	entries: JournalEntry[];
	dropped: number;
}

export const isJournalData = (data: unknown): data is JournalData =>
	typeof data === "object" && data !== null && !("mode" in data) && Array.isArray((data as JournalData).entries);
