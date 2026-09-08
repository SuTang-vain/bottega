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

import { getApp } from "@umwelt/core/app.ts";
import { composited, paintOrder, slice } from "@umwelt/core/render.ts";
import { render } from "./markdown.js";

/** Room enough to scroll through, without shipping a 20K-line file every step. */
const MAX_LINES = 2000;

function tail(lines, limit = MAX_LINES) {
	if (lines.length <= limit) return { lines, dropped: 0 };
	return { lines: lines.slice(-limit), dropped: lines.length - limit };
}

/**
 * What the page is handed for a window: the app's own projection of its
 * state, when it has one, or the buffer as lines. The one presentation step
 * taken here is the agent's half of a conversation, which is markdown and
 * arrives rendered; the person's half is their own words and is shown as typed.
 */
function dataOf(app, win, view, ws) {
	const data = app.snapshot?.(win, view, ws) ?? { lines: tail(win.lines).lines };
	if (Array.isArray(data.turns)) {
		return {
			...data,
			turns: data.turns.map((turn) => (turn.who === "agent" ? { ...turn, html: render(turn.text) } : turn)),
		};
	}
	return data;
}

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
		data: dataOf(app, win, shown, ws),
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
			accounts: config.accounts ?? {},
			instructions: config.instructions ?? "",
		},
		screen: { budget: ws.data.viewport.budget, used },
		windows,
		...extra,
	};
}
