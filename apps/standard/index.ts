/** The standard apps, as a set.
 *
 * Core defines what an app is and ships none. A runtime that wants the usual
 * desktop — a conversation, a listing of the workdir, an editor, a terminal,
 * the agent's notes and plan, its journal — installs this set once, before it
 * opens a workspace. One that wants something else registers its own. Slack is
 * not here: it is a service with an account, and a runtime that offers it
 * registers `@bottega/app-slack` beside this set.
 */

import { fileURLToPath } from "node:url";
import { board } from "@bottega/app-board/index.ts";
import { chat } from "@bottega/app-chat/index.ts";
import { editor } from "@bottega/app-editor/index.ts";
import { files } from "@bottega/app-files/index.ts";
import { journal } from "@bottega/app-journal/index.ts";
import { notes_app as notes } from "@bottega/app-notes/index.ts";
import { tasks } from "@bottega/app-tasks/index.ts";
import { terminal } from "@bottega/app-terminal/index.ts";
import { type AppDef, registerApps } from "@bottega/core/app.ts";
import { type Installed, packagesIn, registerPackages } from "@bottega/install/index.ts";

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

/**
 * Where the apps that ship as nothing but a manifest live: `apps/<name>/agent-app.json`,
 * one file each — git, GitHub, Linear, Notion, Jira, Calendar, Gmail. They are
 * packages like any a person installs, and load the same way; shipping one is
 * putting its manifest here.
 */
const SHIPPED = fileURLToPath(new URL("../", import.meta.url));

/** The shipped manifest packages, read and not loaded. */
export function shippedPackages(): Installed[] {
	return packagesIn(SHIPPED);
}

/** Register the shipped manifest packages. One that fails is reported, and the rest still load. */
export function installShippedPackages(): Promise<{ name: string; error?: string }[]> {
	return registerPackages(SHIPPED);
}
