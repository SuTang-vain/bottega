/** A tracker: a list of work that the person and the agent both act on.
 *
 * This is to a plan what `channels` is to a conversation: the app, built once
 * over a backend that holds the items. `board` is it over a file kept with the
 * project; a Linear backend would be it over Linear's API. Same verbs, same
 * window for the model — the backend is only where the list lives and who
 * else can see it. What a person sees is the app's, not the library's: the
 * tasks app draws its own panel; a Linear app would draw none, since its
 * person-side is Linear.
 *
 * It differs from the agent's own `tasks` in one way that matters: both sides
 * act on it. A person ticks an item off on their screen, and the agent sees a
 * `[user]` line in its journal and a changed window; the agent marks one done,
 * and the person sees it move. Neither is told — both look.
 */

import {
	type AppDef,
	type RunCtx,
	replaceBuffer,
	splitVerb,
	type WindowState,
	type Workspace,
} from "@umwelt/core/app.ts";

import { type Item, MARK, type Status, type Actor as Who } from "./model.ts";

export type { Actor, Item, Status } from "./model.ts";
export { MARK } from "./model.ts";

/** Where the items live. Every method sees the workspace, for the project and the store. */
export interface Backend {
	/** The app's name: `app(board, "done t3")`. */
	name: string;
	/** The name for a person. */
	label?: string;
	/** What it is, said to a person choosing whether a chat has it. */
	about?: string;
	/** The line for the model's app catalog. */
	summary: string;
	list(ws: Workspace): Promise<Item[]>;
	add(ws: Workspace, item: { text: string; acceptance: string }, by: Who): Promise<Item>;
	update(ws: Workspace, id: string, patch: Partial<Pick<Item, "text" | "status" | "note">>, by: Who): Promise<Item>;
	remove(ws: Workspace, id: string, by: Who): Promise<void>;
}

const VERBS = [
	"list — the whole board, fresh from where it lives",
	"add <text> | <acceptance> — a new item, with the concrete check that will decide it is done, e.g. `add write the migration | alembic upgrade head exits 0`",
	"start <id> — take an item on; it becomes the one you are doing, and the one you were doing goes back to todo",
	"done <id> <how it came out> — finish an item, once its acceptance has actually been checked",
	"drop <id> [why] — abandon an item",
	"reopen <id> — back to todo",
	"edit <id> <text> — reword an item",
	"remove <id> — take an item off the board for good",
];

function items(win: WindowState): Item[] {
	return Array.isArray(win.state.items) ? (win.state.items as Item[]) : [];
}

/** Draw the list as the model reads it: id, mark, text, and how a finished one came out. */
function redraw(win: WindowState, list: Item[]): void {
	win.state.items = list;
	if (!list.length) {
		replaceBuffer(
			win,
			"(nothing planned — `add <text> | <how it will be checked>` puts an item on the list; the person can too)",
		);
		win.scroll = 0;
		return;
	}
	const lines = list.map((item) => {
		let line = `${item.id} ${MARK[item.status]} ${item.text}`;
		if ((item.status === "done" || item.status === "dropped") && item.note) line += `   ✓ ${item.note}`;
		else if (item.acceptance) line += `   ⊙ ${item.acceptance}`;
		if (item.by === "user") line += "   [user]";
		return line;
	});
	replaceBuffer(win, lines.join("\n"));
	win.scroll = 0;
}

/** Ask the backend, redraw, answer the model. */
async function refresh(backend: Backend, ctx: RunCtx): Promise<Item[]> {
	const list = await backend.list(ctx.ws);
	redraw(ctx.win, list);
	return list;
}

function idAndRest(rest: string): { id: string; rest: string } {
	const [id = "", ...more] = rest.trim().split(/\s+/);
	return { id, rest: more.join(" ").trim() };
}

function unquote(text: string): string {
	const t = text.trim();
	const q = t[0];
	return (q === '"' || q === "'") && t.endsWith(q) && t.length > 1 ? t.slice(1, -1) : t;
}

export function trackerApp(backend: Backend): AppDef {
	const noun = backend.name;
	return {
		name: backend.name,
		label: backend.label,
		about: backend.about,
		summary: backend.summary,
		// On screen from the start and never closed by the agent alone: it is the
		// one window both sides are looking at, and a shared list the agent has
		// put away is a list the person is still editing into the dark.
		defaults: { budget: 450, anchor: "top", locked: true, volatile: true },
		openAtStart: "",
		verbs: VERBS,
		async open(_arg, win, _ctx) {
			win.title = backend.label ?? backend.name;
			win.state.items = [];
			redraw(win, []);
		},
		status(win) {
			const list = items(win);
			if (!list.length) return "empty";
			const open = list.filter((item) => item.status === "todo" || item.status === "doing").length;
			const doing = list.filter((item) => item.status === "doing").length;
			return `${open} open${doing ? `, ${doing} doing` : ""}`;
		},
		snapshot(win) {
			return { items: items(win) };
		},
		// The window is a view of the list where it lives, so every step begins
		// by looking again: what the person did since is on screen before the
		// agent decides anything.
		onStep(win) {
			void win;
		},
		async input(text, ctx) {
			const { verb, rest } = splitVerb(text);
			const by: Who = ctx.env.actor ?? "agent";
			const say = (item: Item, did: string) => `${item.id} ${did}${by === "user" ? " (by the person)" : ""}`;
			switch (verb) {
				case "":
					throw new Error(`say what to do: ${VERBS.map((line) => line.split(" ")[0]).join(", ")}`);
				case "list":
				case "refresh": {
					const list = await refresh(backend, ctx);
					return `${list.length} item(s) in ${noun}`;
				}
				case "add": {
					const [text = "", acceptance = ""] = rest.split(/\s+\|\s+/, 2).map(unquote);
					if (!text.trim())
						throw new Error("add takes what to put on the list, and after a `|` how it will be checked");
					const item = await backend.add(ctx.ws, { text: text.trim(), acceptance: acceptance.trim() }, by);
					await refresh(backend, ctx);
					return say(item, `added: ${item.text}${item.acceptance ? ` (check: ${item.acceptance})` : ""}`);
				}
				case "start":
				case "done":
				case "drop":
				case "reopen": {
					const { id, rest: note } = idAndRest(rest);
					if (!id) throw new Error(`${verb} takes an item id, e.g. \`${verb} t3\``);
					const status: Status =
						verb === "start" ? "doing" : verb === "done" ? "done" : verb === "drop" ? "dropped" : "todo";
					// One thing is being done at a time: starting another puts the last one back.
					if (status === "doing") {
						for (const other of await backend.list(ctx.ws)) {
							if (other.status === "doing" && other.id !== id)
								await backend.update(ctx.ws, other.id, { status: "todo" }, by);
						}
					}
					const item = await backend.update(ctx.ws, id, { status, ...(note ? { note: unquote(note) } : {}) }, by);
					await refresh(backend, ctx);
					return say(item, `${status}${item.note && status !== "todo" ? ` — ${item.note}` : ""}`);
				}
				case "edit": {
					const { id, rest: text } = idAndRest(rest);
					if (!id || !text) throw new Error("edit takes an item id and its new text");
					const item = await backend.update(ctx.ws, id, { text: unquote(text) }, by);
					await refresh(backend, ctx);
					return say(item, `now reads: ${item.text}`);
				}
				case "remove": {
					const { id } = idAndRest(rest);
					if (!id) throw new Error("remove takes an item id");
					await backend.remove(ctx.ws, id, by);
					await refresh(backend, ctx);
					return `${id} removed${by === "user" ? " (by the person)" : ""}`;
				}
				default:
					throw new Error(
						`${noun} has no verb '${verb}' — it has: ${VERBS.map((line) => line.split(" ")[0]).join(", ")}`,
					);
			}
		},
	};
}
