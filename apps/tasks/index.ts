/** tasks — what the agent means to do, and how it will know each thing is done.
 *
 * This exists because of a specific, repeated failure. On real benchmark tasks
 * the agent did not fail for lack of hands — it read, wrote, ran commands fine —
 * it failed by *deciding it was finished when it was not*: it cleared four
 * persistence hooks, saw one HTTP 200, and stopped, while the grader waited 60s
 * for the hooks to respawn and caught the fake output. A todo list alone would
 * not have helped; it remembered *what* to do. What it lacked was a standing,
 * on-screen statement of *how each item would be verified as done*.
 *
 * So a task carries an optional `acceptance` — the check that decides it, written
 * when the task is planned — and closing it takes a `note` saying how that check
 * actually came out. Both stay rendered, so "have I really finished?" is a
 * question the screen keeps asking rather than one the agent has to remember to.
 *
 * Two levels (project → task) so several concurrent lines of work stay sorted.
 * Three live states — todo, doing, done — plus dropped, because an agent that
 * cannot say "I am on this one now" loses its place every step. The `doing` task
 * is the planning counterpart of the editor's current tab: the one thing in
 * focus.
 *
 * Docked, like the journal: always last, never scrolled off, `close` refuses it.
 * The journal is what has happened; this is what is meant to.
 */

import { StringEnum, type Tool, Type } from "@earendil-works/pi-ai";
import type { AppDef } from "@umwelt/core/app.ts";
import { replaceBuffer, type WindowState } from "@umwelt/core/app.ts";

type Status = "todo" | "doing" | "done" | "dropped";

interface Task {
	id: string;
	text: string;
	acceptance: string;
	status: Status;
	note: string;
}

interface Project {
	name: string;
	tasks: Task[];
}

const MARK: Record<Status, string> = { todo: "☐", doing: "●", done: "☑", dropped: "⊗" };

function projects(win: WindowState): Project[] {
	const value = win.state.projects;
	if (!Array.isArray(value)) {
		win.state.projects = [];
		return win.state.projects as Project[];
	}
	return value as Project[];
}

function allTasks(win: WindowState): Task[] {
	return projects(win).flatMap((p) => p.tasks);
}

function findTask(win: WindowState, id: string): { task: Task; project: Project } | undefined {
	for (const project of projects(win)) {
		const task = project.tasks.find((t) => t.id === id);
		if (task) return { task, project };
	}
	return undefined;
}

/** Redraw the whole list — it is short by nature, so all of it is shown. */
function redraw(win: WindowState): void {
	const ps = projects(win);
	if (!ps.every((p) => p.tasks.length)) {
		// Drop projects that ended up empty (all tasks dropped, say).
		win.state.projects = ps.filter((p) => p.tasks.length);
	}
	const live = projects(win);
	if (!live.length) {
		replaceBuffer(win, "(no tasks yet — `task_add` to plan the work, with an `acceptance` for how each is done)");
		return;
	}
	const lines: string[] = [];
	for (const project of live) {
		lines.push(project.name);
		for (const t of project.tasks) {
			let line = `  ${t.id} ${MARK[t.status]} ${t.text}`;
			if (t.status === "done" && t.note) line += `   ✓ ${t.note}`;
			else if (t.acceptance) line += `   ⊙ ${t.acceptance}`;
			lines.push(line);
		}
	}
	replaceBuffer(win, lines.join("\n"));
	win.scroll = 0;
}

const TOOLS: Tool[] = [
	{
		name: "task_add",
		description:
			"Add a task under a project (the project is created if new). Give an `acceptance`: the concrete check " +
			"that will decide the task is really done — not that you attempted it, that it holds. That check stays " +
			"on screen so you verify it before closing the task.",
		parameters: Type.Object({
			project: Type.String({ description: "Project name; groups related tasks." }),
			text: Type.String({ description: "What to do." }),
			acceptance: Type.Optional(Type.String({ description: "How you will confirm it is done (the passing check)." })),
		}),
	},
	{
		name: "task_update",
		description:
			"Change a task's status. Use `doing` when you start it (it becomes your current focus), `done` when its " +
			"acceptance check passes — pass a `note` saying how it came out — or `dropped` to abandon it.",
		parameters: Type.Object({
			task: Type.String({ description: "Task id, e.g. 't3'." }),
			status: StringEnum(["todo", "doing", "done", "dropped"], { description: "New status." }),
			note: Type.Optional(Type.String({ description: "For `done`: how the acceptance check actually came out." })),
		}),
	},
];

export const tasks: AppDef = {
	name: "tasks",
	label: "Tasks",
	about: "The agent's plan, as a checklist.",

	snapshot(win) {
		const projects = Array.isArray(win.state.projects) ? (win.state.projects as Record<string, unknown>[]) : [];
		return {
			projects: projects.map((project) => ({
				name: String(project.name ?? ""),
				tasks: (Array.isArray(project.tasks) ? (project.tasks as Record<string, unknown>[]) : []).map((task) => ({
					id: task.id,
					text: task.text,
					acceptance: task.acceptance ?? "",
					status: task.status ?? "todo",
					note: task.note ?? "",
				})),
			})),
		};
	},
	summary: "your plan: projects and tasks, each with how it will be verified done; cannot be closed",
	defaults: { budget: 500, anchor: "top", locked: true, volatile: true },
	openAtStart: "",
	tools: TOOLS,

	open(_arg, win) {
		win.state.projects = [];
		win.state.nextId = 1;
		win.title = "plan";
		redraw(win);
	},

	status(win) {
		const ts = allTasks(win);
		const open = ts.filter((t) => t.status === "todo" || t.status === "doing").length;
		const doing = ts.filter((t) => t.status === "doing").length;
		if (!ts.length) return "empty";
		return `${open} open${doing ? `, ${doing} doing` : ""}`;
	},

	run(name, args, ctx) {
		const win = ctx.win;

		if (name === "task_add") {
			const projectName = String(args.project ?? "").trim();
			const text = String(args.text ?? "").trim();
			if (!projectName || !text) throw new Error("task_add needs a project and text");
			const ps = projects(win);
			let project = ps.find((p) => p.name === projectName);
			if (!project) {
				project = { name: projectName, tasks: [] };
				ps.push(project);
			}
			const n = typeof win.state.nextId === "number" ? win.state.nextId : 1;
			win.state.nextId = n + 1;
			const task: Task = {
				id: `t${n}`,
				text,
				acceptance: String(args.acceptance ?? "").trim(),
				status: "todo",
				note: "",
			};
			project.tasks.push(task);
			redraw(win);
			return `added ${task.id} to ${projectName}${task.acceptance ? " (with acceptance)" : ""}`;
		}

		if (name === "task_update") {
			const id = String(args.task ?? "").trim();
			const found = findTask(win, id);
			if (!found) throw new Error(`no task '${id}' (add one with task_add)`);
			const status = String(args.status ?? "") as Status;
			if (!MARK[status]) throw new Error("status must be todo, doing, done, or dropped");
			found.task.status = status;
			if (status === "done") found.task.note = String(args.note ?? "").trim();
			// Only one task is the current focus at a time.
			if (status === "doing") {
				for (const t of allTasks(win)) if (t.id !== id && t.status === "doing") t.status = "todo";
			}
			redraw(win);
			const remaining = allTasks(win).filter((t) => t.status === "todo" || t.status === "doing").length;
			return `${id} → ${status}${status === "done" ? ` (${remaining} task(s) still open)` : ""}`;
		}

		throw new Error(`tasks: unknown tool '${name}'`);
	},
};
