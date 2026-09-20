/** A tracker: a list of work, as an app, over a backend that holds the items.
 *
 * This is to a plan what `channels` is to a conversation: the app, built once
 * over a backend that holds the items. `board` is it over a file kept with the
 * project; `tasks` is it over the agent's own window; a Linear backend would be
 * it over Linear's API. Same verbs, same window for the model — the backend is
 * only where the list lives and who else can see it. What a person sees is the
 * app's, not the library's: the board draws a panel; a Linear app would draw
 * none, since its person-side is Linear.
 *
 * Both sides act on it. A person ticks an item off on their screen, and the
 * agent sees a `[user]` line in its journal and a changed window; the agent
 * marks one done, and the person sees it move. Neither is told — both look.
 */

import {
	type Actor,
	type AppDef,
	appState,
	type Ctx,
	empty,
	replaceBuffer,
	type Schema,
	StringEnum,
	Type,
	type Verb,
	type WindowState,
} from "@bottega/core/app.ts";

import { type Item, MARK, type Status, type TrackerData } from "./model.ts";

export type { Actor, Item, Status, TrackerData } from "./model.ts";
export { isTrackerData, MARK } from "./model.ts";

/**
 * Where the items live. Every method sees the hook's context: the workspace,
 * for a list kept with the session or the project, and `ctx.config`, for one
 * kept by a service that needs a key.
 */
export interface Backend<C = Record<string, unknown>> {
	/** The app's name, and the prefix of its tools: `board_add`. */
	name: string;
	/** The name for a person. */
	label?: string;
	/** What it is, said to a person choosing whether a chat has it. */
	about?: string;
	/** The line for the model's app catalog. */
	summary: string;
	/** A paragraph the system prompt carries while the app is enabled: how to use it well. */
	guidance?: string;
	/** The window's title. Absent, the label. */
	title?: string;
	/** The window's share of the screen. Absent, the tracker's usual. */
	budget?: number;
	/** Installed into a session rather than standard: reached through `app(name, "…")`. */
	installable?: boolean;
	/** What the service needs from the person, as `AppDef.config` takes it. */
	config?: Schema;
	/** Try a candidate settings object against the service. */
	verify?(config: C): Promise<string> | string;
	list(ctx: Ctx<C>): Promise<Item[]>;
	add(ctx: Ctx<C>, item: { text: string; acceptance: string }, by: Actor): Promise<Item>;
	update(ctx: Ctx<C>, id: string, patch: Partial<Pick<Item, "text" | "status" | "note">>, by: Actor): Promise<Item>;
	remove(ctx: Ctx<C>, id: string, by: Actor): Promise<void>;
}

/** What the window keeps: the list as last drawn, so `status` and `snapshot` need not ask the backend. */
export type State = { items: Item[] };

const id = Type.String({ description: "The item's id, as the window shows it: 't3' on the plan, 'b3' on the board." });

const VERBS: Verb[] = [
	{
		name: "list",
		description: "The whole list, fresh from where it lives. The window is redrawn from it.",
		params: Type.Object({}),
		navigation: true,
	},
	{
		name: "add",
		description: "A new item, with the concrete check that will decide it is done. The window shows it with its id.",
		params: Type.Object({
			text: Type.String({ description: "What to do: 'write the migration'." }),
			acceptance: Type.Optional(
				Type.String({
					description:
						"The check that decides it is done, exact: 'alembic upgrade head exits 0', not 'migration works'.",
				}),
			),
		}),
	},
	{
		name: "set",
		description:
			"Move an item: 'doing' takes it on (the one you were doing goes back to todo), 'done' finishes it once " +
			"its acceptance has actually been checked, 'dropped' abandons it, 'todo' reopens it. Say how it came " +
			"out, or why.",
		params: Type.Object({
			id,
			status: StringEnum(["todo", "doing", "done", "dropped"], { description: "Where it goes." }),
			note: Type.Optional(
				Type.String({
					description: "How the check came out ('ran in 40s', '401 on the old token'), or why it was dropped.",
				}),
			),
		}),
	},
	{
		name: "edit",
		description: "Reword an item. Its id, state and check stay.",
		params: Type.Object({ id, text: Type.String({ description: "The new wording." }) }),
	},
	{
		name: "remove",
		description: "Take an item off the list for good.",
		params: Type.Object({ id }),
	},
];

function items(win: WindowState<State>): Item[] {
	return appState(win, "items", () => [], Array.isArray);
}

/** Draw the list as the model reads it: id, mark, text, and how a finished one came out. */
function redraw(win: WindowState<State>, list: Item[], app: string): void {
	win.state.items = list;
	if (!list.length) {
		replaceBuffer(win, empty("nothing planned", `${app}_add to start`));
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

function text(args: Record<string, unknown>, key: string): string {
	const value = args[key];
	return typeof value === "string" ? value.trim() : "";
}

export function trackerApp<C = Record<string, unknown>>(backend: Backend<C>): AppDef<State, C> {
	const name = backend.name;
	return {
		name,
		label: backend.label,
		about: backend.about,
		summary: backend.summary,
		...(backend.guidance ? { guidance: backend.guidance } : {}),
		...(backend.installable ? { installable: true } : {}),
		...(backend.config ? { config: backend.config } : {}),
		...(backend.verify ? { verify: backend.verify.bind(backend) } : {}),
		// On screen from the start and never closed by the agent alone: it is the
		// one window both sides are looking at, and a shared list the agent has
		// put away is a list the person is still editing into the dark.
		defaults: { budget: backend.budget ?? 450, anchor: "top", locked: true, volatile: true },
		openAtStart: "",
		verbs: VERBS,
		async act(call, ctx) {
			const by = ctx.actor;
			const say = (item: Item, did: string) => `${item.id} ${did}${by === "user" ? " (by the person)" : ""}`;
			const refresh = async () => {
				const list = await backend.list(ctx);
				redraw((await ctx.door()) as WindowState<State>, list, name);
				return list;
			};
			const idOf = () => {
				const value = text(call.args, "id");
				if (!value) throw new Error(`${call.verb} takes an item id, as the window shows it`);
				return value;
			};
			switch (call.verb) {
				case "list": {
					const list = await refresh();
					return `${list.length} item(s) in ${name}`;
				}
				case "add": {
					const what = text(call.args, "text");
					if (!what) throw new Error("add takes what to put on the list");
					const item = await backend.add(ctx, { text: what, acceptance: text(call.args, "acceptance") }, by);
					await refresh();
					return say(item, `added: ${item.text}${item.acceptance ? ` (check: ${item.acceptance})` : ""}`);
				}
				case "set": {
					const id = idOf();
					const status = text(call.args, "status") as Status;
					const note = text(call.args, "note");
					// One thing is being done at a time: starting another puts the last one back.
					if (status === "doing") {
						for (const other of await backend.list(ctx)) {
							if (other.status === "doing" && other.id !== id)
								await backend.update(ctx, other.id, { status: "todo" }, by);
						}
					}
					const item = await backend.update(ctx, id, { status, ...(note ? { note } : {}) }, by);
					await refresh();
					return say(item, `${status}${note ? ` — ${note}` : ""}`);
				}
				case "edit": {
					const id = idOf();
					const wording = text(call.args, "text");
					if (!wording) throw new Error("edit takes the item's new text");
					const item = await backend.update(ctx, id, { text: wording }, by);
					await refresh();
					return say(item, `now reads: ${item.text}`);
				}
				case "remove": {
					const id = idOf();
					await backend.remove(ctx, id, by);
					await refresh();
					return `${id} removed${by === "user" ? " (by the person)" : ""}`;
				}
				default:
					throw new Error(`${name} has no verb '${call.verb}'`);
			}
		},
		open(_arg, win) {
			win.title = backend.title ?? backend.label ?? name;
			redraw(win, [], name);
		},
		status(win) {
			const list = items(win);
			if (!list.length) return "empty";
			const open = list.filter((item) => item.status === "todo" || item.status === "doing").length;
			const doing = list.filter((item) => item.status === "doing").length;
			return `${open} open${doing ? `, ${doing} doing` : ""}`;
		},
		snapshot(win): TrackerData {
			return { items: items(win) };
		},
	};
}
