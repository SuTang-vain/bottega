/** journal — everything the agent has done, one elided line each.
 *
 * A traditional agent loop hands the model its whole transcript, which is doing
 * three jobs at once: *what I did*, *what came back*, and *what I was thinking*.
 * The middle one belongs in the windows — copying tool results into a log would
 * rebuild the message list and undo the design. The other two live here.
 *
 * The shape is a log, and nobody reads a log by reading every line in full. So:
 *
 * - **every action is recorded**, including tab switches and scrolling. An
 *   earlier version filtered navigation out because it was 86% of the volume;
 *   that was the harness deciding for the agent what mattered. Navigation is
 *   also the *most* useful thing to have when the agent is lost in navigation —
 *   it is a back stack, the thing a browser or an editor keeps for exactly this.
 * - **each entry is one elided line, but the call itself is explicit.** The tool
 *   name is never abbreviated and the arguments are shown in call form, because
 *   what the agent needs to remember is *how it actually operated* — a log of
 *   prose summaries teaches it nothing about its own tool use, and makes
 *   repeated work hard to spot. Only the values are elided. a `post` records
 *   that a message was sent, not the message: the chat window already holds it.
 * - **the agent expands what it needs.** `journal_find` filters by text, tool,
 *   or step; `journal_expand` opens one entry in full. That is how a log is
 *   read.
 *
 * It is **locked**, so `close` refuses it: a window whose only job is retention
 * loses every competition for screen space, because it is never the thing that
 * looks urgent. It is also **volatile**, so it paints last — it grows on every
 * step whatever the agent does, and a window like that anywhere but the end
 * throws away the cache of everything behind it, every turn.
 */

import { type Tool, Type } from "@earendil-works/pi-ai";
import { type AppDef, replaceBuffer, result, stateNumber, stateString, type WindowState } from "@umwelt/core/app.ts";

/**
 * Entries kept in storage. Search reaches all of them; only the view rolls, so
 * widening the view is always possible and never loses anything.
 */
/** Characters of an entry's summary before it is elided. */
const SUMMARY = 64;

export /**
 * Nothing bounds how many of these are kept, on purpose.
 *
 * A cap on storage is a cap on memory: it decides, months before anybody asks,
 * which part of a session stops being answerable. Sessions here do not end when
 * the context fills — there is no compaction — so a project's record is meant to
 * outlast any one sitting, and throwing away the oldest is the one thing that
 * cannot be undone.
 *
 * What bounds cost is `maxContent`, which decides how much of it is *rendered*.
 * That is the right place: rendering is what is paid for every turn, and keeping
 * is not.
 *
 * TODO: this array lives in `workspace.json`, rewritten whole on every save, so
 * "keep everything" has a real ceiling in write cost rather than in policy. The
 * answer is a database — an append-only log or SQLite beside the session, read
 * by range — and not another number.
 */

/** How many entries a snapshot hands a front end at most. */
const SNAPSHOT_ENTRIES = 600;

interface Entry {
	/** `s12.3`: step twelve, third action. Stable, so it can be expanded by name. */
	id: string;
	step: number;
	tool: string;
	args: string;
	note: string;
	/** Set when the person did it, not the agent. */
	actor?: "user";
}

function entries(win: WindowState): Entry[] {
	const value = win.state.entries;
	if (!Array.isArray(value)) {
		win.state.entries = [];
		return win.state.entries as Entry[];
	}
	return value as Entry[];
}

function expanded(win: WindowState): string[] {
	const value = win.state.expanded;
	return Array.isArray(value) ? (value as string[]) : [];
}

/**
 * Shorten to `limit`, saying how much was left out.
 *
 * A bare `…` tells the reader that something was cut but not whether it was a
 * word or a thousand lines, and the difference matters: `content=import sys…`
 * looks like a small file. Naming the remainder turns an ambiguous fragment into
 * a fact about the call — and for a whole-file `write`, that fact is the size of
 * what was just re-emitted.
 */
function elide(text: string, limit = SUMMARY): string {
	const flat = text.replace(/\s+/g, " ").trim();
	if (flat.length <= limit) return flat;
	const lines = text.split("\n").length;
	// Lines are the unit for anything multi-line; characters for a long one-liner.
	const rest = lines > 1 ? `+${lines} lines` : `+${flat.length - limit + 1} chars`;
	return `${flat.slice(0, Math.max(0, limit - 1))}…${rest}`;
}

/**
 * The call as it was made: full tool name, arguments in `key=value` form with
 * only the values shortened. Reading `editor_tab(tab=SPEC.md)` back is what
 * makes a repeated action recognisable as repetition.
 */
function callForm(tool: string, args: string): string {
	if (!args || args === "{}") return `${tool}()`;
	try {
		const parsed = JSON.parse(args) as Record<string, unknown>;
		const parts = Object.entries(parsed).map(
			([key, value]) => `${key}=${elide(typeof value === "string" ? value : JSON.stringify(value), 30)}`,
		);
		return `${tool}(${parts.join(" ")})`;
	} catch {
		return `${tool}(${elide(args, 40)})`;
	}
}

/** Entries matching the current filter, or the recent tail when there is none. */
function view(win: WindowState): { rows: Entry[]; label: string; matched: number } {
	const all = entries(win);
	const query = stateString(win, "query").toLowerCase();
	const tool = stateString(win, "tool");
	const since = stateNumber(win, "since", 0);

	if (!query && !tool && !since) return { rows: all, label: `${all.length}`, matched: all.length };
	const rows = all.filter(
		(entry) =>
			(!tool || entry.tool === tool) &&
			(!since || entry.step >= since) &&
			(!query || `${entry.tool} ${entry.args} ${entry.note}`.toLowerCase().includes(query)),
	);
	const terms = [query && `"${query}"`, tool && `tool=${tool}`, since && `since s${since}`].filter(Boolean);
	return {
		rows,
		label: `${rows.length} of ${all.length} matching ${terms.join(" ")}`,
		matched: rows.length,
	};
}

/**
 * Rebuild the visible buffer: one line per entry, expanded ones in full.
 *
 * `follow` snaps back to the newest entry, which is what a new action should do
 * and what filtering or expanding should not — an agent that scrolled back to
 * read something would otherwise lose its place the moment it looked closer.
 */
function redraw(win: WindowState, follow = false): void {
	const { rows } = view(win);
	if (!rows.length) {
		replaceBuffer(win, "(nothing matches — `journal_find` with no arguments shows recent activity)");
		return;
	}
	const open = new Set(expanded(win));
	const lines: string[] = [];
	for (const entry of rows) {
		// Every action says whose it was. The agent's are marked as its own and as
		// itself, so a line is never read as somebody else's, or as nobody's.
		const who = entry.actor === "user" ? "[user] " : entry.tool === "think" ? "" : "[agent (you)] ";
		const call =
			entry.tool === "think" ? `think ${elide(entry.note, 72)}` : `${who}${callForm(entry.tool, entry.args)}`;
		const result = entry.tool === "think" ? "" : ` → ${elide(entry.note, 44)}`;
		lines.push(`${entry.id.padEnd(7)} ${call}${result}`);
		if (!open.has(entry.id)) continue;
		if (entry.args && entry.args !== "{}") lines.push(`        args ${entry.args}`);
		if (entry.note.length > SUMMARY) lines.push(`        ${entry.note}`);
	}
	const scroll = win.scroll;
	replaceBuffer(win, lines.join("\n"));
	if (!follow) win.scroll = scroll;
}

/** Record one step's actions. `text` is the agent's own line, kept as an entry. */
/**
 * Everything the agent has done, in full.
 *
 * The window elides each entry to a line, because the agent is reading a log and
 * nobody reads a log line by line. A person watching the same log wants the same
 * entries without the eliding, and this is the other face of the same buffer —
 * not a second record kept alongside it.
 */
export function activity(win: WindowState): Entry[] {
	return entries(win);
}

export function appendEntries(
	win: WindowState,
	step: number,
	text: string,
	actions: { name: string; arguments?: Record<string, unknown>; note: string; actor?: "agent" | "user" }[],
): void {
	const all = entries(win);
	let n = 0;
	let u = 0;
	if (text.trim()) {
		all.push({ id: `s${step}.0`, step, tool: "think", args: "", note: text.trim().split("\n")[0] ?? "" });
	}
	for (const action of actions) {
		const user = action.actor === "user";
		all.push({
			id: user ? `s${step}.u${++u}` : `s${step}.${++n}`,
			step,
			tool: action.name,
			args: JSON.stringify(action.arguments ?? {}),
			// The window id prefix is noise in a log that is already per-window.
			note: action.note.replace(/^w\d+: /, ""),
			...(user ? { actor: "user" as const } : {}),
		});
	}
	redraw(win, true);
}

const TOOLS: Tool[] = [
	{
		name: "journal_find",
		description:
			"Search the journal. The matches open in a window of their own, so the recent activity stays where it " +
			"was — use it to answer questions about your own past: which files you have already opened, whether you " +
			"have tried something before. `close` the result when you are done with it.",
		parameters: Type.Object({
			query: Type.Optional(Type.String({ description: "Text to match against the tool, arguments and result." })),
			tool: Type.Optional(Type.String({ description: "Only this tool, e.g. 'editor_replace'." })),
			since_step: Type.Optional(Type.Number({ description: "Only steps at or after this one." })),
		}),
	},
	{
		name: "journal_expand",
		description:
			"Show one journal entry in full — its arguments and its complete result. Entries are elided to one line " +
			"each, so this is how you read the detail of something you did earlier.",
		parameters: Type.Object({ entry: Type.String({ description: "Entry id, e.g. 's12.3'." }) }),
	},
];

export const journal: AppDef = {
	name: "journal",
	label: "Journal",
	about: "Everything the agent has done, one line per action.",

	snapshot(win) {
		const all = entries(win);
		return { entries: all.slice(-SNAPSHOT_ENTRIES), dropped: Math.max(0, all.length - SNAPSHOT_ENTRIES) };
	},

	onStep(win, step, text, actions) {
		appendEntries(win, step, text, actions);
	},
	summary:
		"a searchable log of every action you have taken, one elided line each; always the last window on the screen",
	// A log is the one window that grows without the agent deciding to grow it, so
	// it has a ceiling where a file window does not. But the first number chosen
	// for that ceiling — 1200 tokens, about 48 entries — was far under what a real
	// run holds, and it did real damage: on a 43-step task the journal was cut on
	// 20 screens and on an 89-step one it was cut on 68, hiding the first 52
	// actions from an agent whose only memory this is. The prompt tells it to read
	// the journal to notice it is repeating itself, and both of those runs took
	// roughly twice the steps they had ever taken before.
	//
	// 12000 holds about 500 entries of the length real runs produce, which is well
	// past anything this suite has done — the longest was 100. The screen it sits
	// on spends 10K of 219K, so a tighter ceiling was never buying anything, and if
	// this one ever does bite, `resize` pins the window and skips it entirely.
	// Locked *and* volatile, which is the whole of what `dock` used to mean rolled
	// into one app. It cannot be closed because it is the agent's memory, and it
	// paints last because it grows on every step whatever the agent does — a
	// window like that in the middle of the screen throws away everything behind
	// it, every turn. The notes and the plan claim only the first half.
	defaults: { budget: 450, anchor: "bottom", locked: true, volatile: true, maxContent: 12_000 },
	openAtStart: "",
	tools: TOOLS,

	open(_arg, win) {
		win.state.entries = [];
		win.state.expanded = [];
		// Second person, like every other word the OS draws: the screen speaks in
		// one voice, and it is the OS talking to the agent, titles included.
		win.title = "what you have done";
		replaceBuffer(win, "(nothing yet)");
	},

	/**
	 * Where the agent is in its own history.
	 *
	 * A log the agent cannot locate itself in is worse than none: it reads a
	 * tail, assumes it is everything, and concludes it has done less than it has.
	 * So this states the total, which entries are in view, and what is out of
	 * view — separating "older than the view holds" from "filtered out by
	 * something I asked for", because the way back differs.
	 */
	chrome(win) {
		const all = entries(win);
		const { rows } = view(win);
		const span = rows.length ? `${rows[0]?.id}…${rows[rows.length - 1]?.id}` : "nothing";

		// No count of "how many are hidden": nothing here hides anything any more.
		// What does not fit is clipped by the screen budget, which says so itself on
		// the line it clips at, and a search opens its own window rather than
		// filtering this one.
		const bits = [`${all.length} operation${all.length === 1 ? "" : "s"}`, `${span}`];
		const open = expanded(win);
		if (open.length) bits.push(`expanded ${open.join(" ")}`);
		return [`── ${bits.join(" · ")} ──`];
	},

	status(win) {
		return `${entries(win).length} ops`;
	},

	async run(name, args, ctx) {
		const win = ctx.win;

		if (name === "journal_find") {
			const query = String(args.query ?? "").trim();
			const tool = String(args.tool ?? "").trim();
			const since = Number(args.since_step ?? 0);
			if (!query && !tool && !since) {
				return `the journal window is already showing what fits of its ${entries(win).length} operations`;
			}
			const all = entries(win);
			const rows = all.filter(
				(entry) =>
					(!tool || entry.tool === tool) &&
					(!since || entry.step >= since) &&
					(!query || `${entry.tool} ${entry.args} ${entry.note}`.toLowerCase().includes(query.toLowerCase())),
			);
			const terms = [query && `"${query}"`, tool && `tool=${tool}`, since && `since s${since}`]
				.filter(Boolean)
				.join(" ");
			// Into a window of its own. Filtering the journal in place replaced the
			// recent activity with the matches — which is the thing the agent reads
			// the journal for — and getting it back meant remembering to search for
			// nothing. A result is its own object, like every other result here.
			const found = await result(ctx, "journal", `journal ${terms}`, `find:${terms}`);
			replaceBuffer(
				found,
				rows.length
					? rows.map((entry) => `${entry.id.padEnd(7)} ${callForm(entry.tool, entry.args)} → ${entry.note}`).join("\n")
					: `(nothing matches ${terms})`,
			);
			found.scroll = 0;
			return `${rows.length} of ${all.length} match ${terms} — in ${found.id}`;
		}

		if (name === "journal_expand") {
			const id = String(args.entry ?? "").trim();
			const entry = entries(win).find((row) => row.id === id);
			if (!entry) throw new Error(`no journal entry '${id}' — ids look like 's12.3'`);
			const open = new Set(expanded(win));
			if (open.has(id)) open.delete(id);
			else open.add(id);
			win.state.expanded = [...open];
			redraw(win);
			return open.has(id) ? `expanded ${id}` : `collapsed ${id}`;
		}

		throw new Error(`journal: unknown tool '${name}'`);
	},
};
