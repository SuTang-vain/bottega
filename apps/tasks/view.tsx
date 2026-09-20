/** The agent's own plan, for a person to read: the tracker's window, and no panel. Nobody but the agent writes it. */

import { Window } from "@bottega/tracker/view.tsx";
import type { AppView } from "@bottega/ui/view.ts";
import { isTasksData, type TasksData } from "./shape.ts";
import "./view.css";

export const view: AppView<TasksData> = { is: isTasksData, Window };
