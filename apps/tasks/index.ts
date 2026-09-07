/** Tasks: the plan, as the tracker over a list kept with the project.
 *
 * Kept with the project rather than the session, because the plan is the one
 * thing here that is meant to outlive a chat: the person and the agent work
 * through it across as many sessions as it takes, and a new chat in the same
 * directory opens onto the same plan. That is also what a Linear backend
 * would mean, so switching backends does not change what the app is.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, projectDirOf, type Workspace } from "@umwelt/core/app.ts";
import { type Backend, type Item, trackerApp } from "@umwelt/tracker/index.ts";

interface File {
	next: number;
	items: Item[];
}

function fileOf(ws: Workspace): string {
	return join(projectDirOf(ws), "tasks.json");
}

function read(ws: Workspace): File {
	const path = fileOf(ws);
	if (!existsSync(path)) return { next: 1, items: [] };
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<File>;
		return {
			next: typeof parsed.next === "number" ? parsed.next : 1,
			items: Array.isArray(parsed.items) ? parsed.items : [],
		};
	} catch {
		return { next: 1, items: [] };
	}
}

function write(ws: Workspace, file: File): void {
	const path = fileOf(ws);
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, `${JSON.stringify(file, null, "\t")}\n`);
}

const now = () => Math.floor(Date.now() / 1000);

function find(file: File, id: string): Item {
	const item = file.items.find((entry) => entry.id === id);
	if (!item) throw new Error(`no item '${id}' (have: ${file.items.map((entry) => entry.id).join(", ") || "none"})`);
	return item;
}

export const localBackend: Backend = {
	name: "tasks",
	label: "Tasks",
	about: "The plan: a list of work you and the agent both act on, kept with the project.",
	summary:
		"the plan, shared with the person: items either of you can add, start, finish or drop, each with how it will be " +
		"checked; a `[user]` mark is theirs; cannot be closed",
	async list(ws) {
		return read(ws).items;
	},
	async add(ws, { text, acceptance }, by: Actor) {
		const file = read(ws);
		const item: Item = { id: `t${file.next}`, text, acceptance, status: "todo", note: "", by, at: now() };
		file.next += 1;
		file.items.push(item);
		write(ws, file);
		return item;
	},
	async update(ws, id, patch, by) {
		const file = read(ws);
		const item = find(file, id);
		Object.assign(item, patch, { by, at: now() });
		write(ws, file);
		return item;
	},
	async remove(ws, id) {
		const file = read(ws);
		find(file, id);
		file.items = file.items.filter((item) => item.id !== id);
		write(ws, file);
	},
};

export const tasks = trackerApp(localBackend);
