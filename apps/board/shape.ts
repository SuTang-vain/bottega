/** What the board's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

import { isTrackerData, type TrackerData } from "@bottega/tracker/model.ts";

export type BoardData = TrackerData;

export const isBoardData = (data: unknown): data is BoardData => isTrackerData(data);
