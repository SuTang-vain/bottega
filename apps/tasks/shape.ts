/** What the tasks app's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

import { isTrackerData, type TrackerData } from "@bottega/tracker/model.ts";

export type TasksData = TrackerData;

export const isTasksData = (data: unknown): data is TasksData => isTrackerData(data);
