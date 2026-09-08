/** The standard apps' views, as a set a front end installs beside the apps. */

import { view as board } from "@umwelt/app-board/view.tsx";
import { view as chat } from "@umwelt/app-chat/view.tsx";
import { view as editor } from "@umwelt/app-editor/view.tsx";
import { view as files } from "@umwelt/app-files/view.tsx";
import { view as journal } from "@umwelt/app-journal/view.tsx";
import { view as notes } from "@umwelt/app-notes/view.tsx";
import { view as tasks } from "@umwelt/app-tasks/view.tsx";
import { view as terminal } from "@umwelt/app-terminal/view.tsx";
import type { AppView } from "@umwelt/view/index.ts";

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
