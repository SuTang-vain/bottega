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

import { type Tool, Type } from "@earendil-works/pi-ai";
import { type AppDef, appState, replaceBuffer, type WindowState } from "@umwelt/core/app.ts";

interface Note {
	id: string;
	text: string;
	/** Where it came from, when the agent bothers to say — a path, a command. */
	source: string;
}

function notes(win: WindowState): Note[] {
	return appState<Note[]>(win, "notes", () => [], Array.isArray);
}

function redraw(win: WindowState): void {
	const all = notes(win);
	if (!all.length) {
		replaceBuffer(win, "(nothing noted yet)");
		return;
	}
	replaceBuffer(win, all.map((n) => `${n.id}  ${n.text}${n.source ? `  — ${n.source}` : ""}`).join("\n"));
	win.scroll = 0;
}

const TOOLS: Tool[] = [
	{
		name: "note_add",
		description:
			"Write down something you have learned, so it survives the window that taught it. A note stays on " +
			"screen for the rest of the run and is never shortened. This is what makes closing a file safe: keep " +
			"the finding, drop the file. Give a `source` — a path, a command — when it helps you go back.",
		parameters: Type.Object({
			text: Type.String({ description: "The finding, in one line." }),
			source: Type.Optional(Type.String({ description: "Where it came from, e.g. 'src/db.py:41'." })),
		}),
	},
	{
		name: "note_update",
		description:
			"Replace a note you already have, when what you knew got sharper or turned out to be only half true. " +
			"Amending keeps its place; removing and re-adding does not.",
		parameters: Type.Object({
			note: Type.String({ description: "Note id, e.g. 'n2'." }),
			text: Type.String({ description: "What you now know, in one line." }),
			source: Type.Optional(Type.String({ description: "Where it came from." })),
		}),
	},
	{
		name: "note_remove",
		description:
			"Forget a note: it was wrong, or it stopped being true. This is not `close` — `close` stops showing " +
			"something that still exists, and a note that is no longer on screen is a note you no longer have.",
		parameters: Type.Object({ note: Type.String({ description: "Note id, e.g. 'n2'." }) }),
	},
];

export const notes_app: AppDef = {
	name: "notes",
	label: "Notes",
	about: "What the agent has learned, kept for the whole session.",

	snapshot(win) {
		return { notes: Array.isArray(win.state.notes) ? win.state.notes : [] };
	},
	summary: "what you have learned — findings that outlive the windows they came from; cannot be closed",
	// Volatile: the agent writes a note when it learns something, which recency
	// cannot predict — so left in the paint order this window drifts to the front
	// and then changes there, throwing away everything behind it. Measured over
	// 1,134 recorded turns, painting it last is worth +5 points of prefix reuse
	// together with `tasks`.
	defaults: { budget: 400, anchor: "top", locked: true, volatile: true },
	openAtStart: "",
	guidance: `What you *learned* is not on disk. Pass a \`note\` to \`close\` and it is kept
after the window is gone — \`close(target=db.py, note="the schema is in
migrations/, not models.py")\`. That is the last moment you can write it down,
because afterwards you are no longer looking at it and have no other memory of
it. \`note_add\` does the same thing when you are not closing anything.`,
	tools: TOOLS,

	open(_arg, win) {
		win.state.notes = [];
		win.state.nextId = 1;
		win.title = "what you have learned";
		redraw(win);
	},

	status(win) {
		const n = notes(win).length;
		return n ? `${n} note${n > 1 ? "s" : ""}` : "empty";
	},

	// Where `close(note=…)` lands: the same as `note_add`, because it is.
	keep(text, source, ctx) {
		return notes_app.run?.("note_add", { text, source }, ctx) ?? "";
	},

	run(name, args, ctx) {
		const win = ctx.win;
		const all = notes(win);

		if (name === "note_add") {
			const text = String(args.text ?? "").trim();
			if (!text) throw new Error("note needs some text");
			const next = typeof win.state.nextId === "number" ? win.state.nextId : all.length + 1;
			const id = `n${next}`;
			win.state.nextId = next + 1;
			all.push({ id, text, source: String(args.source ?? "").trim() });
			redraw(win);
			return `noted ${id}`;
		}

		if (name === "note_update") {
			const id = String(args.note ?? "").trim();
			const note = all.find((n) => n.id === id);
			if (!note) throw new Error(`no note '${id}' (have: ${all.map((n) => n.id).join(", ") || "none"})`);
			const text = String(args.text ?? "").trim();
			if (!text) throw new Error("note_update needs some text");
			note.text = text;
			if (args.source !== undefined) note.source = String(args.source ?? "").trim();
			redraw(win);
			return `updated ${id}`;
		}

		if (name === "note_remove") {
			const id = String(args.note ?? "").trim();
			const at = all.findIndex((n) => n.id === id);
			if (at < 0) throw new Error(`no note '${id}' (have: ${all.map((n) => n.id).join(", ") || "none"})`);
			all.splice(at, 1);
			redraw(win);
			return `forgot ${id} (${all.length} left)`;
		}

		throw new Error(`notes: unknown tool '${name}'`);
	},
};
