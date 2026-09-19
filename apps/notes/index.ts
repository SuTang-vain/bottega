/** notes — what the agent has learned, kept after the window that taught it.
 *
 * The other two memories on screen answer different questions. `tasks` is what
 * is meant to happen and how it will be checked; `journal` is what happened,
 * elided to one line each and rolling off as it grows. Neither holds a *fact*.
 *
 * That gap is what makes closing anything expensive. A window is the only place
 * a file's contents exist, so shutting one is forgetting — and an agent that
 * cannot afford to forget cannot afford to close, which is why ten files pile up
 * in the editor sharing one budget between them, and why the shell keeps
 * winning: `cat` shows you a file and costs nothing afterwards, while `read`
 * commits an editor pane for the rest of the run.
 *
 * A person working across a dozen files does not keep them all open. They write
 * down the part that matters — "the config lives in settings/base.py", "the API
 * returns a list, not an object", "line 340 is the bug" — and close the file.
 * These are those notes: short, deliberate, never elided, and removable when
 * they stop being true.
 *
 * Docked, so a fact does not scroll away. Cheap on purpose: one line each, and
 * the agent decides what earns one.
 */

import {
	type AppDef,
	appState,
	empty,
	nextId,
	noSuch,
	replaceBuffer,
	Type,
	type Verb,
	type WindowState,
} from "@bottega/core/app.ts";
import type { Note } from "./shape.ts";

type State = {
	notes: Note[];
	/** `nextId`'s counter: ids are never reused, even after a removal. */
	next_n: number;
};

function notes(win: WindowState): Note[] {
	return appState<Note[]>(win, "notes", () => [], Array.isArray);
}

function redraw(win: WindowState): void {
	const all = notes(win);
	if (!all.length) {
		replaceBuffer(win, empty("nothing noted yet", "notes_add to keep one"));
		return;
	}
	replaceBuffer(win, all.map((n) => `${n.id}  ${n.text}${n.source ? `  — ${n.source}` : ""}`).join("\n"));
	win.scroll = 0;
}

function add(win: WindowState, text: string, source: string): string {
	if (!text) throw new Error("a note needs some text");
	const id = nextId(win, "n");
	notes(win).push({ id, text, source });
	redraw(win);
	return `noted ${id}`;
}

function find(win: WindowState, id: string): Note {
	const all = notes(win);
	const note = all.find((n) => n.id === id);
	if (note) return note;
	const ids = all.map((n) => n.id);
	throw noSuch("note", id, ids);
}

const verbs: Verb[] = [
	{
		name: "add",
		description:
			"Write down something you have learned, so it survives the window that taught it. A note stays on " +
			"screen for the rest of the run and is never shortened. This is what makes closing a file safe: keep " +
			"the finding, drop the file. Give a `source` — a path, a command — when it helps you go back.",
		params: Type.Object({
			text: Type.String({ description: "The finding, in one line." }),
			source: Type.Optional(Type.String({ description: "Where it came from, e.g. 'src/db.py:41'." })),
		}),
	},
	{
		name: "update",
		description:
			"Replace a note you already have, when what you knew got sharper or turned out to be only half true. " +
			"Amending keeps its place; removing and re-adding does not.",
		params: Type.Object({
			note: Type.String({ description: "Note id, e.g. 'n2'." }),
			text: Type.String({ description: "What you now know, in one line." }),
			source: Type.Optional(Type.String({ description: "Where it came from." })),
		}),
	},
	{
		name: "remove",
		description:
			"Forget a note: it was wrong, or it stopped being true. This is not `close` — `close` stops showing " +
			"something that still exists, and a note that is no longer on screen is a note you no longer have.",
		params: Type.Object({ note: Type.String({ description: "Note id, e.g. 'n2'." }) }),
	},
];

export const notes_app: AppDef<State> = {
	name: "notes",
	label: "Notes",
	about: "What the agent has learned, kept for the whole session.",
	summary: "what you have learned — findings that outlive the windows they came from; cannot be closed",
	// Volatile: a note is written when the agent learns something, which recency
	// cannot predict, so the window paints last rather than drifting to the front
	// and changing there. Measured over 1,134 recorded turns: +5 points of prefix
	// reuse together with `tasks`.
	defaults: { budget: 400, anchor: "top", locked: true, volatile: true },
	openAtStart: "",
	guidance: `What you *learned* is not on disk. Pass a \`note\` to \`close\` and it is kept
after the window is gone — \`close(target=db.py, note="the schema is in
migrations/, not models.py")\`. That is the last moment you can write it down,
because afterwards you are no longer looking at it and have no other memory of
it. \`notes_add\` does the same thing when you are not closing anything: to keep
something for yourself instead of saying it, write a note.`,
	verbs,

	async act(call, ctx) {
		const win = await ctx.door();
		const args = call.args;
		const text = String(args.text ?? "").trim();
		switch (call.verb) {
			case "add":
				return add(win, text, String(args.source ?? "").trim());
			case "update": {
				const note = find(win, String(args.note ?? "").trim());
				if (!text) throw new Error("notes_update needs some text");
				note.text = text;
				if (args.source !== undefined) note.source = String(args.source).trim();
				redraw(win);
				return `updated ${note.id}`;
			}
			case "remove": {
				const all = notes(win);
				const note = find(win, String(args.note ?? "").trim());
				all.splice(all.indexOf(note), 1);
				redraw(win);
				return `forgot ${note.id} (${all.length} left)`;
			}
			default:
				throw new Error(`notes: no verb '${call.verb}'`);
		}
	},

	// Where `close(note=…)` lands: the same as `notes_add`, because it is.
	async keep(note, ctx) {
		return add(await ctx.door(), note.text.trim(), note.source.trim());
	},

	open(_arg, win) {
		win.state.notes = [];
		win.title = "what you have learned";
		redraw(win);
	},

	status(win) {
		const n = notes(win).length;
		return n ? `${n} note${n > 1 ? "s" : ""}` : "empty";
	},

	snapshot(win) {
		return { notes: notes(win) };
	},
};
