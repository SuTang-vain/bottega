/** Everything that is true of the chat rather than said in it: where it is, what is answering, what it costs. */

import { Chevron } from "@bottega/ui/glyphs.tsx";
import { tilde } from "../state.ts";
import { tokens } from "./format.ts";

export function Status({
	session,
	shown,
	viewing,
	spending,
	onConfigure,
}: {
	session: BottegaSession;
	shown: BottegaScreen;
	viewing: number | null;
	spending: { cost: number; cached: number } | null;
	onConfigure: () => void;
}) {
	const what = [
		session.model,
		session.contextBudget ? `${tokens(session.contextBudget)} ctx` : null,
		`reasoning ${session.thinking ?? "off"}`,
	]
		.filter(Boolean)
		.join("  ·  ");
	const cost = [
		`${tokens(shown.used)} / ${tokens(shown.budget)} tok`,
		viewing != null ? `viewing step ${viewing}` : `step ${session.step}`,
		spending ? `cache ${Math.round(spending.cached * 100)}%` : null,
		spending ? `$${spending.cost.toFixed(3)}` : null,
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<footer className="status">
			<span className="path" title={session.workdir}>
				{tilde(session.workdir)}
			</span>
			<button type="button" className="chip" title="This chat's settings" onClick={onConfigure}>
				{what}
				<Chevron />
			</button>
			<span className="spent">{cost}</span>
		</footer>
	);
}
