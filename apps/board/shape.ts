/** What the board's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

import type { Item } from "@umwelt/tracker/model.ts";

export interface BoardData {
	items: Item[];
}

export const isBoardData = (data: unknown): data is BoardData =>
	typeof data === "object" && data !== null && Array.isArray((data as BoardData).items);
