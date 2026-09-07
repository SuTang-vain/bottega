/** What the editor app's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

import type { WindowView } from "@umwelt/view/index.ts";

export interface Region {
	gap: number;
	from: number;
	to: number;
	bufferFrom: number;
	lines: string[];
	clipped: number;
}

export interface EditorData {
	path: string;
	relative: string;
	total: number;
	regions: Region[];
	view: WindowView;
}

export const isEditorData = (data: unknown): data is EditorData =>
	typeof data === "object" && data !== null && Array.isArray((data as EditorData).regions);
