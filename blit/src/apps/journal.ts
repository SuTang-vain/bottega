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

/** Entries kept before the oldest fall off. */
const MAX_ENTRIES = 2000;

/** Entries shown when nothing is filtered — the recent tail. */
const TAIL = 40;

/** Characters of an entry's summary before it is elided. */
const SUMMARY = 64;

interface Entry {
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

function expanded(win: WindowState): string[] {
	const value = win.state.expanded;
	return Array.isArray(value) ? (value as string[]) : [];
}

function elide(text: string, limit = SUMMARY): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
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
function view(win: WindowState): { rows: Entry[]; label: string } {
	const all = entries(win);
	const query = stateString(win, "query").toLowerCase();
	const tool = stateString(win, "tool");
	const since = stateNumber(win, "since", 0);

	if (!query && !tool && !since) {
		return { rows: all.slice(-TAIL), label: all.length > TAIL ? `last ${TAIL} of ${all.length}` : `${all.length}` };
	}
	const rows = all.filter(
		(entry) =>
			(!tool || entry.tool === tool) &&
			(!since || entry.step >= since) &&
			(!query || `${entry.tool} ${entry.args} ${entry.note}`.toLowerCase().includes(query)),
	);
	const terms = [query && `"${query}"`, tool && `tool=${tool}`, since && `since s${since}`].filter(Boolean);
	return { rows: rows.slice(-TAIL), label: `${rows.length} of ${all.length} matching ${terms.join(" ")}` };
}

/** Rebuild the visible buffer: one line per entry, expanded ones in full. */
function redraw(win: WindowState): void {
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
	replaceBuffer(win, lines.join("\n"));
	win.scroll = 0;
}

/** Record one step's actions. `text` is the agent's own line, kept as an entry. */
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
	redraw(win);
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
	defaults: { budget: 450, anchor: "bottom", dock: true },
	tools: TOOLS,

	open(_arg, win) {
		win.state.entries = [];
		win.state.expanded = [];
		win.title = "what I have done";
		replaceBuffer(win, "(nothing yet)");
	},

	chrome(win) {
		const open = expanded(win);
		return [`── ${view(win).label} entries${open.length ? ` · expanded ${open.join(" ")}` : ""} ──`];
	},

	status(win) {
		return `${entries(win).length} entries`;
	},

	run(name, args, ctx) {
		const win = ctx.win;

		if (name === "journal_find") {
			const query = String(args.query ?? "").trim();
			const tool = String(args.tool ?? "").trim();
			const since = Number(args.since_step ?? 0);
			win.state.query = query;
			win.state.tool = tool;
			win.state.since = Number.isFinite(since) ? since : 0;
			redraw(win);
			const { rows, label } = view(win);
			if (!query && !tool && !since) return `journal back to recent activity (${label})`;
			return rows.length ? `${label}` : `nothing matches`;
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
