/** The standard apps, as a set.
 *
 * Core defines what an app is and ships none. A runtime that wants the usual
 * desktop — a conversation, a listing of the workdir, an editor, a terminal,
 * the agent's notes and plan, its journal — installs this set once, before it
 * opens a workspace. One that wants something else registers its own. Slack is
 * not here: it is a service with an account, and a runtime that offers it
 * registers `@umwelt/app-slack` beside this set.
 */

import { board } from "@umwelt/app-board/index.ts";
import { chat } from "@umwelt/app-chat/index.ts";
import { editor } from "@umwelt/app-editor/index.ts";
import { files } from "@umwelt/app-files/index.ts";
import { journal } from "@umwelt/app-journal/index.ts";
import { notes_app as notes } from "@umwelt/app-notes/index.ts";
import { tasks } from "@umwelt/app-tasks/index.ts";
import { terminal } from "@umwelt/app-terminal/index.ts";
import { type AppDef, registerApps } from "@umwelt/core/app.ts";

/** Every standard app, in catalog order. */
export const STANDARD_APPS: AppDef[] = [chat, files, editor, terminal, notes, tasks, journal, board];

/**
 * The apps a new workspace enables unless told otherwise: all of them. Every
 * one is local — a file, a directory, a process, a list kept with the project
 * — so a run with nobody watching, a benchmark, can run them all, and the
 * board is a list the agent alone can keep as well as one it shares.
 */
export const DEFAULT_APPS: string[] = STANDARD_APPS.map((app) => app.name);

/** Register the standard set with core. Idempotent. */
export function installStandardApps(): void {
	registerApps(...STANDARD_APPS);
}
