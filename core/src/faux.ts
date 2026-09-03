/** The one line a scripted ("faux") turn is written as.
 *
 * Kept apart from `models.ts` so that writing a trace does not drag in the
 * model catalog: `record.ts` needs the line, not the providers behind it.
 */

/** One recorded turn, in the shape the trajectory recorder and `replay` speak. */
export interface FauxTurn {
	thinking?: string;
	text?: string;
	calls?: { name: string; arguments?: unknown }[];
}

/** Serialise a turn as the single `json:` line `parseFauxScript` reads back. */
export function fauxTurnLine(turn: FauxTurn): string {
	// JSON escapes newlines, so a turn is always exactly one line — which is what
	// lets a whole trajectory be a file of one-line-per-step scripts.
	return `json: ${JSON.stringify(turn)}`;
}
