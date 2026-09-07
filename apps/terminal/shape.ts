/** What the terminal app's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

export interface TerminalData {
	command: string;
	cwd: string;
	code: number | null;
	lines: string[];
	dropped: number;
	total: number;
}

export const isTerminalData = (data: unknown): data is TerminalData =>
	typeof data === "object" && data !== null && "command" in data && Array.isArray((data as TerminalData).lines);
