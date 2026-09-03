/** The workspace, in the terms a GUI can draw it in.
 *
 * blit renders its windows to text because the model reads text. A person does
 * not have to: every app already holds its content as *structure* — the editor
 * has a path, a file and the regions it opened; the terminal has a command, an
 * exit code and output; tasks has projects. This file hands that structure over
 * whole, so the renderer draws an editor as an editor rather than parsing back
 * the numbered lines blit produced for the prompt.
 *
 * Two things travel with every window and are the reason this app exists at all:
 * what it *holds*, and what of that **reached the model this turn** (`view`).
 * The second is invisible in any other agent GUI because no other harness has an
 * answer to it — a transcript is either in the context or it is not.
 */

import { pathOf, relativeTo } from "@umwelt/core/apps/editor.ts";
import { getApp } from "@umwelt/core/apps/index.ts";
import { activity } from "@umwelt/core/apps/journal.ts";
import { conversation } from "@umwelt/core/conversation.ts";
import { composited, paintOrder, slice } from "@umwelt/core/render.ts";
import { render } from "./markdown.js";

/** Room enough to scroll through, without shipping a 20K-line file every step. */
const MAX_LINES = 2000;
const MAX_ENTRIES = 600;

function tail(lines, limit = MAX_LINES) {
	if (lines.length <= limit) return { lines, dropped: 0 };
	return { lines: lines.slice(-limit), dropped: lines.length - limit };
}

/**
 * The editor's regions, with each line's place in the buffer.
 *
 * The window's flat buffer is `[gap?, numbered lines]` per region, in order —
 * the same walk the app does when it builds it. Reproducing it here is what lets
 * a file line be told apart into "the agent has this on screen" and "the agent
 * has this open but the budget did not reach it", which is the whole point of
 * showing a file in this app rather than in an editor.
 */
function editorData(win, view) {
	const state = win.state.file ?? { path: "", lines: [], spans: [] };
	const lines = Array.isArray(state.lines) ? state.lines : [];
	const spans = Array.isArray(state.spans) ? state.spans : [];
	const home = typeof win.state.home === "string" ? win.state.home : "";
	let cursor = 0;
	const regions = spans.map((span, index) => {
		const gap = index > 0 ? span.from - spans[index - 1].to : 0;
		if (index > 0) cursor += 1; // the `⋯ N line(s) not shown ⋯` marker
		const start = cursor;
		const body = lines.slice(span.from, span.to);
		cursor += body.length;
		return {
			gap,
			from: span.from,
			to: span.to,
			// Buffer indices, so `view.from`/`view.to` can be applied per line.
			bufferFrom: start,
			lines: body.slice(0, MAX_LINES),
			clipped: Math.max(0, body.length - MAX_LINES),
		};
	});
	return {
		path: pathOf(win),
		relative: home ? relativeTo(home, pathOf(win)) : pathOf(win),
		total: lines.length,
		regions,
		view,
	};
}

function terminalData(win, _view) {
	const { lines, dropped } = tail(win.lines);
	return {
		command: typeof win.state.command === "string" ? win.state.command : "",
		cwd: typeof win.state.cwd === "string" ? win.state.cwd : "",
		code: typeof win.state.code === "number" ? win.state.code : null,
		lines,
		dropped,
		total: win.lines.length,
	};
}

/**
 * A listing or a search. `ls` gives `name  size` pairs and the two searches give
 * `path:line: text`; both are split here rather than in the page, because the
 * app that produced them is on this side of the wire.
 */
function filesData(win) {
	const mode = win.state.mode === "match" ? "match" : "list";
	const { lines, dropped } = tail(win.lines);
	const entries = lines.map((line) => {
		if (mode === "list") {
			const match = /^(.*?)\s{2,}([\d.]+\s?[KMGTB]*)$/.exec(line);
			return match ? { name: (match[1] ?? "").trim(), meta: match[2] ?? "" } : { name: line, meta: "" };
		}
		const match = /^(.+?):(\d+):(.*)$/.exec(line);
		return match ? { name: match[1], line: Number(match[2]), text: match[3] } : { name: line, text: "" };
	});
	return {
		mode,
		query: typeof win.state.query === "string" ? win.state.query : "",
		cwd: typeof win.state.cwd === "string" ? win.state.cwd : "",
		root: typeof win.state.root === "string" ? win.state.root : "",
		entries,
		dropped,
	};
}

function tasksData(win) {
	const projects = Array.isArray(win.state.projects) ? win.state.projects : [];
	return {
		projects: projects.map((project) => ({
			name: project.name ?? "",
			tasks: (project.tasks ?? []).map((task) => ({
				id: task.id,
				text: task.text,
				acceptance: task.acceptance ?? "",
				status: task.status ?? "todo",
				note: task.note ?? "",
			})),
		})),
	};
}

const EXTRACT = {
	// The agent's half is markdown and arrives rendered; the person's half is
	// their own words and is shown as typed.
	/**
	 * The conversation, from the log beside the session.
	 *
	 * Not from the window. The window is a *rendering* of the conversation and
	 * holds only as much of it as its token budget could ever show, while this
	 * column is the person's own scrollback and must not be clipped by the
	 * agent's budget. Same content, two viewports — which is the relationship
	 * blit has between what a window holds and what fits on a screen.
	 *
	 * A replayed frame has no session behind it, so there is no log to read. That
	 * is not a gap to paper over: a frame is a record of what the agent was
	 * *shown*, and what it was shown is the buffer, which the frame already
	 * carries. Frames recorded while the turns still lived in window state keep
	 * rendering as turns, because they still have them.
	 */
	chat: (win, _view, ws) => {
		const live = ws?.root ? conversation(ws) : Array.isArray(win.state.turns) ? win.state.turns : null;
		if (!live) return { lines: tail(win.lines).lines };
		return { turns: live.map((turn) => (turn.who === "agent" ? { ...turn, html: render(turn.text) } : turn)) };
	},
	editor: (win, view) => editorData(win, view),
	terminal: (win, view) => terminalData(win, view),
	files: (win) => filesData(win),
	tasks: (win) => tasksData(win),
	notes: (win) => ({ notes: Array.isArray(win.state.notes) ? win.state.notes : [] }),
	journal: (win) => {
		const entries = activity(win);
		return { entries: entries.slice(-MAX_ENTRIES), dropped: Math.max(0, entries.length - MAX_ENTRIES) };
	},
};

/**
 * One window, as much of it as is worth sending.
 *
 * `view` is the slice the renderer used for this turn's prompt: `from`/`to` are
 * indices into the window's flat buffer and `cost` is what it spent. A window
 * holding four hundred lines with `view.to - view.from` of forty is a window the
 * agent can only see a tenth of, and that fact belongs on the screen.
 *
 * @param {{ data: { focus: string | null } }} ws — only the focus is read, so a frame can stand in for a workspace
 * @param {import("@umwelt/core/workspace.ts").WindowState} win
 * @param {{ onScreen?: boolean, paint?: number, view?: Pick<import("@umwelt/core/render.ts").Slice, "from" | "to" | "total" | "cost"> }} [options]
 */
export function windowState(ws, win, { onScreen, paint, view: given } = {}) {
	const app = getApp(win.app);
	const sliced = given ?? slice(win);
	const shown = { from: sliced.from, to: sliced.to, total: sliced.total, cost: sliced.cost };
	const extract = EXTRACT[win.app];
	return {
		id: win.id,
		app: win.app,
		title: win.title,
		status: app.status(win),
		locked: win.locked,
		focused: ws.data.focus === win.id,
		collapsed: Boolean(win.collapsed),
		onScreen,
		paint: paint ?? -1,
		budget: win.budget,
		weight: win.weight,
		fixed: win.fixed,
		changedAt: win.changedAt,
		view: shown,
		data: extract ? extract(win, shown, ws) : { lines: tail(win.lines).lines },
	};
}

/**
 * A recorded window, described the same way a live one is.
 *
 * Frames captured before `state`/`buffer` were stored have only the prompt
 * slice; those fall back to `{ lines }`, and the page draws that as text.
 */
export function windowFromFrame(fw) {
	const buffer = Array.isArray(fw.buffer) && fw.buffer.length ? fw.buffer : (fw.lines ?? []);
	/** @type {import("@umwelt/core/workspace.ts").WindowState} */
	const win = {
		id: fw.id,
		app: fw.app,
		title: fw.title || "",
		budget: fw.budget ?? 0,
		weight: fw.weight ?? 1,
		fixed: fw.fixed ?? null,
		locked: Boolean(fw.locked),
		changedAt: fw.changedAt ?? 0,
		collapsed: Boolean(fw.collapsed),
		anchor: "top",
		scroll: 0,
		lines: [...buffer],
		state: fw.state && typeof fw.state === "object" ? structuredClone(fw.state) : {},
		blockHash: "",
	};
	const described = windowState({ data: { focus: fw.focused ? fw.id : null } }, win, {
		onScreen: Boolean(fw.onScreen),
		paint: typeof fw.paint === "number" ? fw.paint : -1,
		view: {
			from: fw.from ?? (buffer.length ? 1 : 0),
			to: fw.to ?? buffer.length,
			total: fw.buffered ?? buffer.length,
			cost: fw.onScreen ? (fw.cost ?? 0) : 0,
		},
	});
	if (fw.state && typeof fw.state === "object") return described;
	return { ...described, data: { lines: fw.lines ?? [] } };
}

/** Everything the page draws, in one object. */
export function snapshot(ws, extra = {}) {
	ws.allocateBudgets();
	const onScreen = new Set(ws.onScreen().map((win) => win.id));
	const order = paintOrder(ws, composited(ws), ws.data.config.order ?? "stable");
	const painted = new Map(order.map((win, index) => [win.id, index]));

	// Paint order first, then whatever is in the workspace but did not make it
	// into this turn's prompt — which is a state a person watching should be able
	// to see, since the agent cannot.
	const windows = [...ws.windows]
		.map((win) => windowState(ws, win, { onScreen: onScreen.has(win.id), paint: painted.get(win.id) ?? -1 }))
		.sort((a, b) => Number(a.paint < 0) - Number(b.paint < 0) || a.paint - b.paint);

	const used = windows.reduce((sum, win) => sum + (win.onScreen ? win.view.cost : 0), 0);
	const config = ws.data.config;
	return {
		session: {
			id: ws.name,
			provider: config.provider,
			model: config.model ?? config.provider,
			workdir: config.workdir,
			step: ws.data.step,
			apps: config.apps,
			contextBudget: config.contextBudget ?? null,
			thinking: config.thinking ?? "off",
		},
		screen: { budget: ws.data.viewport.budget, used },
		windows,
		...extra,
	};
}
