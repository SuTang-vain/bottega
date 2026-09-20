/** handoff — notes left for whoever works in this project next.
 *
 * The example of a third-party app: a package outside the repository's
 * workspace, written against the same contract as the apps that ship, with
 * state that is local and shared. Two agents in two sessions and a person in
 * a third work one list; none is told when another writes — each window asks,
 * after every step, whether what it drew is still what is there.
 */

import { join } from "node:path";
import {
	type AppDef,
	type Ctx,
	empty,
	noSuch,
	replaceBuffer,
	shared,
	Type,
	type WindowState,
} from "@bottega/core/app.ts";

interface Note {
	id: string;
	text: string;
	/** Who left it, and from which session. */
	by: string;
	at: number;
	takenBy?: string;
}

interface Doc {
	next: number;
	notes: Note[];
}

type State = { stamp: string };

const doc = (ctx: Pick<Ctx, "dataDir">) =>
	shared<Doc>(join(ctx.dataDir("project"), "handoff.json"), () => ({ next: 1, notes: [] }));

/** The one acting, as the others will read it: the person, or the agent of this session. */
const who = (ctx: Ctx) => (ctx.actor === "user" ? "the person" : `agent@${ctx.ws.name}`);

function draw(win: WindowState<State>, ctx: Pick<Ctx, "dataDir">): void {
	const file = doc(ctx);
	const open = file.read().notes.filter((note) => !note.takenBy);
	replaceBuffer(
		win,
		open.length
			? open.map((note) => `${note.id}  ${note.text}   — ${note.by}`).join("\n")
			: empty("nothing left for you", "leave <text> when you stop with something unfinished"),
	);
	win.state.stamp = file.stamp();
	win.scroll = 0;
}

const handoff: AppDef<State> = {
	name: "handoff",
	summary:
		"notes left for whoever works in this project next — another agent, a later session, the person: `leave` one " +
		"when you stop with something unfinished, `take` one when you pick it up; everyone here sees the same list",
	defaults: { budget: 300, anchor: "top" },
	openAtStart: "",
	verbs: [
		{
			name: "leave",
			description: "Leave a note for whoever is next: what is unfinished, and where to look.",
			params: Type.Object({ text: Type.String({ description: "The note, whole: they will not have your screen." }) }),
		},
		{
			name: "take",
			description: "Pick a note up: it leaves everyone's list, and is yours to finish.",
			params: Type.Object({ id: Type.String({ description: "The note's id, as the window shows it: 'h2'." }) }),
		},
	],
	async act(call, ctx) {
		const win = (await ctx.door()) as WindowState<State>;
		let said: string;
		if (call.verb === "leave") {
			const text = String(call.args.text ?? "").trim();
			if (!text) throw new Error("leave takes the note");
			let id = "";
			doc(ctx).update((value) => {
				id = `h${value.next}`;
				value.next += 1;
				value.notes.push({ id, text, by: who(ctx), at: Math.floor(Date.now() / 1000) });
				return value;
			});
			said = `${id} left`;
		} else if (call.verb === "take") {
			const id = String(call.args.id ?? "");
			let text = "";
			doc(ctx).update((value) => {
				const note = value.notes.find((entry) => entry.id === id && !entry.takenBy);
				if (!note)
					throw noSuch(
						"note",
						id,
						value.notes.filter((entry) => !entry.takenBy).map((entry) => entry.id),
					);
				note.takenBy = who(ctx);
				text = note.text;
				return value;
			});
			said = `${id} is yours: ${text}`;
		} else throw new Error(`handoff has no verb '${call.verb}'`);
		draw(win, ctx);
		return said;
	},
	open(_arg, win, ctx) {
		win.title = "handoff";
		draw(win, ctx);
	},
	status: (win) => (win.lines.length && !win.lines[0]?.startsWith("(") ? `${win.lines.length} waiting` : "empty"),
	onStep(win, _event, ctx) {
		if (doc(ctx).stamp() !== win.state.stamp) draw(win, ctx);
	},
};

export default handoff;
