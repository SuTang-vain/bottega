/** The agent's plan, for a person to read: its projects and tasks, each with its state. */

import type { AppView } from "@umwelt/view/index.ts";

export interface Task {
	id: string;
	text: string;
	acceptance: string;
	status: string;
	note: string;
}

export interface TasksData {
	projects: { name: string; tasks: Task[] }[];
}

const MARK: Record<string, string> = { todo: "☐", doing: "●", done: "☑", dropped: "⊗" };

export const view: AppView<TasksData> = {
	is: (data): data is TasksData =>
		typeof data === "object" && data !== null && Array.isArray((data as TasksData).projects),
	Window({ data }) {
		if (!data.projects.length) return <div className="stub">No plan yet</div>;
		return (
			<div className="tasks">
				{data.projects.map((project, p) => (
					<div className="project" key={project.name || p}>
						{project.name ? <h4>{project.name}</h4> : null}
						{project.tasks.map((task) => (
							<div className={`task ${task.status}`} key={task.id}>
								<span className="mark">{MARK[task.status] ?? "☐"}</span>
								<span className="what">
									<span className="text">{task.text}</span>
									{task.acceptance ? <span className="acceptance">{task.acceptance}</span> : null}
									{task.note ? <span className="outcome">{task.note}</span> : null}
								</span>
							</div>
						))}
					</div>
				))}
			</div>
		);
	},
};
