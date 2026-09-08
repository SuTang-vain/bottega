/** What the tasks app's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

import type { Item } from "@umwelt/tracker/model.ts";

export interface TasksData {
	items: Item[];
}

export const isTasksData = (data: unknown): data is TasksData =>
	typeof data === "object" && data !== null && Array.isArray((data as TasksData).items);
