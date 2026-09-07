/** Which view draws which app. The standard set, and lines for anything else. */

import { STANDARD_VIEWS } from "@umwelt/apps/views.ts";
import type { AppView } from "@umwelt/view/index.ts";

const VIEWS: Record<string, AppView<any>> = { ...STANDARD_VIEWS };

/** The view for an app, when it has one and the snapshot is its shape. */
export function viewFor(app: string, data: unknown): AppView<unknown> | null {
	const view = VIEWS[app];
	return view?.is(data) ? view : null;
}
