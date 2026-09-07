/** The standard apps, as a set.
 *
 * Core defines what an app is and ships none. A runtime that wants the usual
 * desktop — a conversation, a listing of the workdir, an editor, a terminal,
 * the agent's notes and plan, its journal, and Slack when an account is
 * configured — installs this set once, before it opens a workspace. One that
 * wants something else registers its own.
 */

import { chat } from "@umwelt/app-chat/index.ts";
import { editor } from "@umwelt/app-editor/index.ts";
import { files } from "@umwelt/app-files/index.ts";
import { journal } from "@umwelt/app-journal/index.ts";
import { notes_app as notes } from "@umwelt/app-notes/index.ts";
import { slack } from "@umwelt/app-slack/index.ts";
import { tasks } from "@umwelt/app-tasks/index.ts";
import { terminal } from "@umwelt/app-terminal/index.ts";
import { type AppDef, registerApps } from "@umwelt/core/app.ts";

/** Every standard app, in catalog order. */
export const STANDARD_APPS: AppDef[] = [chat, files, editor, terminal, notes, tasks, journal, slack];

/**
 * The apps a new workspace enables unless told otherwise. Slack is not among
 * them: it needs an account, and a workspace that names it without one has a
 * window standing for a service it cannot reach.
 */
export const DEFAULT_APPS: string[] = ["chat", "files", "editor", "terminal", "notes", "tasks", "journal"];

/** Register the standard set with core. Idempotent. */
export function installStandardApps(): void {
	registerApps(...STANDARD_APPS);
}
