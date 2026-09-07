/** A tracker's window on the agent's screen, drawn for a person to read. */

import type { AppView } from "@umwelt/view/index.ts";
import { type Item, MARK } from "./model.ts";

export interface TrackerData {
	items: Item[];
}

const is = (data: unknown): data is TrackerData =>
	typeof data === "object" && data !== null && Array.isArray((data as TrackerData).items);

function Window({ data }: { data: TrackerData }) {
	if (!data.items.length) return <div className="stub">No plan yet</div>;
	return (
		<div className="tasks">
			{data.items.map((item) => (
				<div className={`task ${item.status}`} key={item.id}>
					<span className="mark">{MARK[item.status]}</span>
					<span className="what">
						<span className="text">{item.text}</span>
						{(item.status === "done" || item.status === "dropped") && item.note ? (
							<span className="outcome">{item.note}</span>
						) : item.acceptance ? (
							<span className="acceptance">{item.acceptance}</span>
						) : null}
					</span>
				</div>
			))}
		</div>
	);
}

/**
 * What every tracker draws on the agent's screen. The person's side is the
 * backend's business: the board draws its own panel, because the board lives
 * here; a Linear backend would draw nothing, because its person-side is
 * Linear.
 */
export const view: AppView<TrackerData> = { is, Window };
