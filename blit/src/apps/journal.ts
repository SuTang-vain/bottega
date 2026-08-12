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
 *   repeated work hard to spot. Only the values are elided. `chat_say` records
 *   that a message was sent, not the message: the chat window already holds it.
 * - **the agent expands what it needs.** `journal_find` filters by text, tool,
 *   or step; `journal_expand` opens one entry in full. That is how a log is
 *   read.
 *
 * It is **docked**: not part of the sequence, never scrolled off, `close`
 * refuses it. A window whose only job is retention loses every competition for
 * screen space, because it is never the thing that looks urgent.
 */

import { Type, type Tool } from "@earendil-works/pi-ai";
import { replaceBuffer, type WindowState } from "../workspace.ts";
import { stateNumber, stateString, type AppDef } from "./index.ts";

/**
 * Entries kept in storage. Search reaches all of them; only the view rolls, so
 * widening the view is always possible and never loses anything.
 */
const MAX_ENTRIES = 2000;

/** Recent entries the view rolls over, before the token budget clips further. */
const DEFAULT_RETAIN = 100;

/** Characters of an entry's summary before it is elided. */
const SUMMARY = 64;

export interface Entry {
	/** `s12.3`: step twelve, third action. Stable, so it can be expanded by name. */
	id: string;
	step: number;
	tool: string;
	args: string;
	note: string;
}

function entries(win: WindowState): Entry[] {
	const value = win.state.entries;
	if (!Array.isArray(value)) {
		win.state.entries = [];
		return win.state.entries as Entry[];
	}
	return value as Entry[];
}

/**
 * How many recent entries the view holds.
 *
 * This is one of four independent controls, and they stack: retention decides
 * how much log the view covers, the window's token budget (`resize`) decides how
 * much of that actually renders, `scroll_window` reaches the rest, and
 * `journal_find` narrows it to what matters.
 */
function retain(win: WindowState): number {
	return Math.max(1, Math.min(MAX_ENTRIES, stateNumber(win, "retain", DEFAULT_RETAIN)));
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

	const keep = retain(win);
	if (!query && !tool && !since) {
		return {
			rows: all.slice(-keep),
			label: all.length > keep ? `last ${keep} of ${all.length}` : `${all.length}`,
			matched: all.length,
		};
	}
	const rows = all.filter(
		(entry) =>
			(!tool || entry.tool === tool) &&
			(!since || entry.step >= since) &&
			(!query || `${entry.tool} ${entry.args} ${entry.note}`.toLowerCase().includes(query)),
	);
	const terms = [query && `"${query}"`, tool && `tool=${tool}`, since && `since s${since}`].filter(Boolean);
	return {
		rows: rows.slice(-keep),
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
		const call = entry.tool === "think" ? `think ${elide(entry.note, 72)}` : callForm(entry.tool, entry.args);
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
	actions: { name: string; arguments?: Record<string, unknown>; note: string }[],
): void {
	const all = entries(win);
	let n = 0;
	if (text.trim()) {
		all.push({ id: `s${step}.0`, step, tool: "think", args: "", note: text.trim().split("\n")[0] ?? "" });
	}
	for (const action of actions) {
		all.push({
			id: `s${step}.${++n}`,
			step,
			tool: action.name,
			args: JSON.stringify(action.arguments ?? {}),
			// The window id prefix is noise in a log that is already per-window.
			note: action.note.replace(/^w\d+: /, ""),
		});
	}
	if (all.length > MAX_ENTRIES) all.splice(0, all.length - MAX_ENTRIES);
	redraw(win, true);
}

const TOOLS: Tool[] = [
	{
		name: "journal_find",
		description:
			"Filter the journal. Call it with no arguments to go back to recent activity. Use it to answer questions " +
			"about your own past — which files you have already opened, whether you have tried something before.",
		parameters: Type.Object({
			query: Type.Optional(Type.String({ description: "Text to match against the tool, arguments and result." })),
			tool: Type.Optional(Type.String({ description: "Only this tool, e.g. 'editor_replace'." })),
			since_step: Type.Optional(Type.Number({ description: "Only steps at or after this one." })),
			limit: Type.Optional(
				Type.Number({
					description:
						"How many recent entries the view holds (default 100). Sticky — it survives later filters. The " +
						"window's token budget still decides how many of those actually render: `resize` the journal " +
						"for more at once, `scroll_window` to reach the rest.",
				}),
			),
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
	summary: "a searchable log of every action you have taken, one elided line each; docked at the end of every screen",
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
	defaults: { budget: 450, anchor: "bottom", dock: true, maxContent: 12_000 },
	tools: TOOLS,

	open(_arg, win) {
		win.state.entries = [];
		win.state.expanded = [];
		win.title = "what I have done";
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
		const { rows, matched } = view(win);
		const span = rows.length ? `${rows[0]?.id}…${rows[rows.length - 1]?.id}` : "nothing";
		const filtering = Boolean(stateString(win, "query") || stateString(win, "tool") || stateNumber(win, "since", 0));

		const bits = [`${all.length} operation${all.length === 1 ? "" : "s"}`];
		if (filtering) {
			// Saying only how many are shown, when a sticky limit hid some of the
			// matches, would understate what the agent actually found.
			bits.push(
				matched > rows.length ? `${matched} match, newest ${rows.length} shown (${span})` : `${matched} match (${span})`,
				"filtered — `journal_find()` with no arguments clears it",
			);
		} else if (all.length > rows.length) {
			bits.push(`in view ${span}, newest ${retain(win)}`, `${all.length - rows.length} older, reach with \`journal_find\``);
		} else {
			bits.push(`all in view (${span})`);
		}
		const open = expanded(win);
		if (open.length) bits.push(`expanded ${open.join(" ")}`);
		return [`── ${bits.join(" · ")} ──`];
	},

	status(win) {
		return `${entries(win).length} ops`;
	},

	run(name, args, ctx) {
		const win = ctx.win;

		if (name === "journal_find") {
			// Sticky, and applied first so the reply describes the view that results.
			if (args.limit !== undefined) win.state.retain = Math.max(1, Math.min(MAX_ENTRIES, Number(args.limit)));
			const query = String(args.query ?? "").trim();
			const tool = String(args.tool ?? "").trim();
			const since = Number(args.since_step ?? 0);
			win.state.query = query;
			win.state.tool = tool;
			win.state.since = Number.isFinite(since) ? since : 0;
			redraw(win);
			const { rows, label } = view(win);
			const total = entries(win).length;
			if (!query && !tool && !since) return `showing the newest ${retain(win)} of ${total} operations`;
			return rows.length ? label : `nothing matches (${total} operations recorded)`;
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
