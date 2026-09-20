/** The standard apps' views, as a set a front end installs beside the apps. */

import { view as board } from "@bottega/app-board/view.tsx";
import { view as chat } from "@bottega/app-chat/view.tsx";
import { view as editor } from "@bottega/app-editor/view.tsx";
import { view as files } from "@bottega/app-files/view.tsx";
import { view as journal } from "@bottega/app-journal/view.tsx";
import { view as notes } from "@bottega/app-notes/view.tsx";
import { view as tasks } from "@bottega/app-tasks/view.tsx";
import { view as terminal } from "@bottega/app-terminal/view.tsx";
import type { AppView } from "@bottega/ui/view.ts";

/** By app id. An app not here is drawn as its lines. */
export const STANDARD_VIEWS: Record<string, AppView<any>> = {
	chat,
	files,
	editor,
	terminal,
	notes,
	journal,
	board,
	tasks,
};
