/** journal — what the agent has actually done, docked at the end of every screen.
 *
 * A traditional agent loop hands the model its whole transcript, and that
 * transcript is quietly doing three jobs: *what I did*, *what came back*, and
 * *what I was thinking*. In a window harness the second one belongs in the
 * windows — copying tool results into a log would rebuild the message list and
 * undo the whole design. The other two do not live anywhere else, so they live
 * here.
 *
 * Three properties, each of which was learned the hard way:
 *
 * - **written by the loop, not the agent.** A `scratch` window with an append
 *   tool went unused for twenty-four steps straight, twice. Anything whose
 *   payoff is deferred to a later turn, an agent will skip: it re-derives its
 *   intent every step and note-taking never looks like the urgent move.
 * - **filtered to actions with consequences.** Logging every call sounds more
 *   faithful, but 86% of them on a measured run were tab switches and scrolls.
 *   A history that is mostly navigation is noise — which is what got the first
 *   version of this window closed on step 2.
 * - **docked.** Not part of the sequence, never scrolled off, `close` refuses
 *   it. A window whose only job is retention loses every competition for screen
 *   space, because it is never the thing that looks urgent.
 *
 * Steps that only moved the view are not recorded at all. That is deliberate:
 * the gap between the last entry and the current step is then visible, and a
 * long gap is exactly the signal an agent lost in a navigation loop needs.
 */

import { push, type WindowState } from "../workspace.ts";
import type { AppDef } from "./index.ts";

const EMPTY = "(nothing changed yet)";

/** Append one step. `lines` are pre-filtered: what changed, and why. */
export function appendHistory(win: WindowState, step: number, lines: string[]): void {
	if (!lines.length) return;
	// Drop the placeholder once there is something real to show.
	if (win.lines.length === 1 && win.lines[0] === EMPTY) win.lines = [];
	push(win, lines.map((line, i) => (i === 0 ? `s${step} ${line}` : `    ${line}`)).join("\n"));
	win.scroll = 0;
}

export const journal: AppDef = {
	name: "journal",
	summary: "a log of what you have actually changed, written for you; docked at the end of every screen",
	defaults: { budget: 400, anchor: "bottom", dock: true },

	open(_arg, win) {
		win.title = "what I have done";
		push(win, EMPTY);
	},

	status(win) {
		const steps = win.lines.filter((line) => /^s\d+ /.test(line)).length;
		return steps ? `${steps} step(s) with changes` : "no changes yet";
	},
};
