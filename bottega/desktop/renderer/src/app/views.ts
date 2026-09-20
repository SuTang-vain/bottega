/** Which view draws which app. The standard set, and lines for anything else. */

import { STANDARD_VIEWS } from "@bottega/apps/views.ts";
import type { AppView } from "@bottega/ui/view.ts";

const VIEWS: Record<string, AppView<any>> = { ...STANDARD_VIEWS };

/** The view for an app, when it has one and the snapshot is its shape. */
export function viewFor(app: string, data: unknown): AppView<unknown> | null {
	const view = VIEWS[app];
	return view?.is(data) ? view : null;
}

/** A window with its view resolved: looked up once, and handed to whatever draws it. */
export interface Drawn {
	win: BottegaWindow;
	view: AppView<unknown> | null;
}

export function resolve(windows: BottegaWindow[]): Drawn[] {
	return windows.map((win) => ({ win, view: viewFor(win.app, win.data) }));
}
