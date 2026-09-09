/** tasks — the agent's own plan: the tracker over a list kept in its window.
 *
 * This exists because of a specific, repeated failure. On real benchmark tasks
 * the agent did not fail for lack of hands — it read, wrote, ran commands fine —
 * it failed by *deciding it was finished when it was not*: it cleared four
 * persistence hooks, saw one HTTP 200, and stopped, while the grader waited 60s
 * for the hooks to respawn and caught the fake output. A todo list alone would
 * not have helped; it remembered *what* to do. What it lacked was a standing,
 * on-screen statement of *how each item would be verified as done*.
 *
 * So an item carries an `acceptance` — the check that decides it, written when
 * the work is planned — and finishing it takes a note saying how that check
 * actually came out. Both stay rendered, so "have I really finished?" is a
 * question the screen keeps asking rather than one the agent has to remember to.
 *
 * The list lives with the session, in the window itself, because it is the
 * agent's plan for this run and nobody else's: the board is the one a person
 * shares. The journal is what has happened; this is what is meant to.
 */

import { appState, nextId, noSuch, type WindowState, type Workspace } from "@umwelt/core/app.ts";
import { type Backend, type Item, type State, trackerApp } from "@umwelt/tracker/index.ts";

const now = () => Math.floor(Date.now() / 1000);

/** The plan's window. Locked, so there is exactly one, and it is open from the start. */
function windowOf(ws: Workspace): WindowState<State> {
	const win = ws.windows.find((win) => win.app === "tasks");
	if (!win) throw new Error("the plan is not open");
	return win as WindowState<State>;
}

function itemsOf(win: WindowState<State>): Item[] {
	return appState(win, "items", () => [], Array.isArray);
}

function find(list: Item[], id: string): Item {
	const item = list.find((entry) => entry.id === id);
	if (!item)
		throw noSuch(
			"item",
			id,
			list.map((entry) => entry.id),
		);
	return item;
}

export const sessionBackend: Backend = {
	name: "tasks",
	label: "Tasks",
	about: "The agent's plan, as a checklist.",
	summary: "your plan: what you mean to do, each with how it will be verified done; cannot be closed",
	guidance: `**Turn the request into tasks before you start — even a one-file job.** Read
the instruction and \`tasks_add\` one task per *specific requirement* it states,
each with an \`acceptance\` that quotes the requirement exactly: not "configure
logging" but "log_format named \`detailed\` containing $time_local
$request_method $status $http_user_agent". Named values, exact strings, every
listed field — copy them verbatim, because the grader checks the letter, not
the spirit. A task with no acceptance is a task you cannot verify.
\`tasks_set(status=doing)\` when you take one on; \`done\` only when its acceptance
has actually been checked, with a \`note\` on how it came out. The most common
way to fail is to stop at the first sign of success — one HTTP 200, one passing
case — when the requirement was stricter, named something specific, or is
re-checked later.`,
	title: "plan",
	budget: 500,
	async list(ws) {
		return itemsOf(windowOf(ws));
	},
	async add(ws, { text, acceptance }, by) {
		const win = windowOf(ws);
		const item: Item = { id: nextId(win, "t"), text, acceptance, status: "todo", note: "", by, at: now() };
		itemsOf(win).push(item);
		return item;
	},
	async update(ws, id, patch, by) {
		const item = find(itemsOf(windowOf(ws)), id);
		Object.assign(item, patch, { by, at: now() });
		return item;
	},
	async remove(ws, id) {
		const win = windowOf(ws);
		const list = itemsOf(win);
		find(list, id);
		win.state.items = list.filter((item) => item.id !== id);
	},
};

export const tasks = trackerApp(sessionBackend);
