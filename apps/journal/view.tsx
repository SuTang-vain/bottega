/** The journal, for a person: every action, grouped by the step it was taken in. */

import type { AppView } from "@umwelt/view/index.ts";
import "./view.css";
import { isJournalData, type JournalData, type JournalEntry } from "./shape.ts";

const OBVIOUS = new Set(["command", "text", "path", "pattern", "target", "summary", "note"]);

/** A call's arguments on one line, the obvious ones unlabelled. */
export function args(raw: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw || "{}");
	} catch {
		return raw;
	}
	if (!parsed || typeof parsed !== "object") return String(raw);
	return Object.entries(parsed)
		.map(([key, value]) => {
			const text = typeof value === "string" ? value : JSON.stringify(value);
			const brief = text.length > 90 ? `${text.slice(0, 90)}…` : text;
			return OBVIOUS.has(key) ? brief : `${key}=${brief}`;
		})
		.join("  ")
		.replace(/\n/g, " ⏎ ");
}

export const view: AppView<JournalData> = {
	is: isJournalData,
	Window({ data }) {
		if (!data.entries.length) return <div className="stub">Nothing done yet</div>;
		const steps: { step: number; ops: JournalEntry[] }[] = [];
		for (const entry of data.entries) {
			const last = steps[steps.length - 1];
			if (last?.step === entry.step) last.ops.push(entry);
			else steps.push({ step: entry.step, ops: [entry] });
		}
		return (
			<div className="journal">
				{steps.map(({ step, ops }) => (
					<div className="step-group" key={step}>
						<div className="no">{`s${step}`}</div>
						<div className="ops">
							{ops.map((entry) => (
								<div className={`op${entry.actor === "user" ? " by-user" : ""}`} key={entry.id}>
									<span className="by">{entry.actor === "user" ? "user" : "agent (you)"}</span>
									<span className="tool">{entry.tool}</span>
									<span className="what">{args(entry.args) || entry.note.split("\n")[0]}</span>
								</div>
							))}
						</div>
					</div>
				))}
			</div>
		);
	},
};
