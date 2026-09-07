/** What the files app's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

export interface FilesEntry {
	name: string;
	meta?: string;
	line?: number;
	text?: string;
}

export interface FilesData {
	mode: "list" | "match";
	query: string;
	cwd: string;
	root: string;
	entries: FilesEntry[];
	dropped: number;
}

export const isFilesData = (data: unknown): data is FilesData =>
	typeof data === "object" && data !== null && "mode" in data && Array.isArray((data as FilesData).entries);
