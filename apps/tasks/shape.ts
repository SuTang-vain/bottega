/** What the tasks app's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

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

export const isTasksData = (data: unknown): data is TasksData =>
	typeof data === "object" && data !== null && Array.isArray((data as TasksData).projects);
