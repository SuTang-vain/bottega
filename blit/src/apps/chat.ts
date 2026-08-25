/** chat — the conversation with the user, which has two faces.
 *
 * Every app renders into a window for the agent. This one also renders into a
 * terminal for the person, and those are not two copies of a conversation —
 * they are two views of one buffer. The agent's view is budgeted and scrolls
 * like any other window; the person's view is their terminal's own scrollback,
 * which no token budget should be allowed to clip. Same content, different
 * viewport, which is the same relationship this harness has between what a
 * window holds and what fits on a screen.
 *
 * There used to be an `emit` callback here, a side channel from the app to
 * whatever front end was listening. That made the front end's transcript a
 * second copy, and two copies can disagree. There is no channel now: a front
 * end reads the window, because the window is the conversation.
 */

import { Type, type Tool } from "@earendil-works/pi-ai";
import { replaceBuffer, type WindowState } from "../workspace.ts";
import { appState, result, type AppDef } from "./index.ts";

/**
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
 *
 * TODO: and this is still the one place where a growing thing is a single block
 * with a cap on it, which is the shape every other app was split *out of* — one
 * file, one command, one search, one window. A conversation is a run of turns
 * and there is no reason it must arrive as one window: a turn, or a topic, could
 * be its own, closable when it is finished with and reopened by `chat_find` the
 * way a search result already is. It would also settle where the conversation
 * paints, which is currently one flag for a window whose oldest half never
 * changes and whose newest changes every turn.
 */
/** One message. Both faces read these; neither reads the rendering. */
export interface Turn {
	/** `m3`. Stable, so a front end can ask for what came after what it has. */
	id: string;
	step: number;
	who: "user" | "agent";
	text: string;
}

/**
 * The conversation, oldest first.
 *
 * Held as structure, and the window's lines are a *rendering* of it — the way
 * the journal holds entries and renders them elided. It was the other way round
 * for a while: the buffer held `agent: …` lines and both faces parsed them back
 * into messages, which is a display format doing a data structure's job. It lost
 * every line of a multi-line message but the first, and an agent quoting a log
 * that contained the line `user: …` produced a message from the user that the
 * user had never sent.
 */
export function conversation(win: WindowState): Turn[] {
	return appState<Turn[]>(win, "turns", () => [], Array.isArray);
}

function post(win: WindowState, who: "user" | "agent", text: string, step: number): void {
	const turns = conversation(win);
	turns.push({ id: `m${turns.length + 1}`, step, who, text });
	render(win);
	win.scroll = 0;
}

/** The window is a view of the conversation, not the place it is kept. */
// Rendered as `you:`, not `agent:`. A fresh model with no history did not
// recognise "agent" as itself — it greeted the same greeting six times because
// its own replies read like somebody else's. The label follows the voice the
// whole screen speaks in: everything the agent reads is the OS addressing it,
// the system prompt says "you" for the agent throughout, and the locked
// windows are titled "what you have done", "what you have learned". One voice,
// one referent — a lone first-person label among all that would be the only
// word on the screen whose speaker had changed.
const speaker = (who: Turn["who"]) => (who === "agent" ? "you" : who);

function render(win: WindowState): void {
	const turns = conversation(win);
	if (!turns.length) return replaceBuffer(win, "[chat opened]");
	replaceBuffer(win, turns.map((turn) => `${speaker(turn.who)}: ${turn.text}`).join("\n\n"));
}

/** Post what the person said. The other half of `chat_send`, into the same state. */
export function userSays(win: WindowState, text: string, step = 0): void {
	post(win, "user", text, step);
}

const TOOLS: Tool[] = [
	{
		name: "chat_find",
		description:
			"Search the conversation. The matches open in a window of their own, so the latest exchange stays " +
			"where it is. A long session scrolls the early part out of the conversation window; this reaches it, " +
			"so what somebody asked for an hour ago is still answerable. `close` the result when you are done.",
		parameters: Type.Object({
			query: Type.Optional(Type.String({ description: "Text to match against what either of you said." })),
			who: Type.Optional(
				Type.Union([Type.Literal("user"), Type.Literal("you")], { description: "Only one side of it." }),
			),
		}),
	},
	{
		name: "chat_send",
		description:
			"Say something to the user. This is the only thing they ever see — your actions, your edits and your " +
			"reasoning are all invisible from their side. It does not end your turn: say what you are about to do, " +
			"carry on, and say how it went. A reply that already shows as the conversation's last line is delivered — " +
			"do not send it again. To keep something for yourself instead, write a note.",
		parameters: Type.Object({ text: Type.String({ description: "The message." }) }),
	},
];

export const chat: AppDef = {
	name: "chat",
	summary: "your conversation with the user — the `you:` lines are what you have already said",
	// Locked, and painted like anything else. It was once pinned to the front,
	// which is the worst place for a window that changes every time the person
	// speaks — everything behind it loses its cache entry each turn. The fix then
	// was to make it closable, on the theory that nothing was lost because the
	// conversation is state and the window is only a view of it. That was wrong:
	// the state *is* the window's, so closing the chat threw away what the user
	// had asked for, and the agent went on with no record of the task.
	//
	// `locked` says only that it cannot be closed, so both things now hold: the
	// conversation cannot be lost, and it still drifts forward through the paint
	// order when nobody has spoken for a while, which is where it belongs.
	//
	// Volatile only when somebody is actually talking to it, which is the one
	// window where that distinction exists. In a benchmark run the conversation is
	// one message and then silence, so recency predicts it perfectly and painting
	// it last costs 8 points of reuse; in a real session it changes at both ends of
	// every turn, and leaving it in the paint order costs 12. Neither number is
	// wrong — they are different sessions, and this says so rather than averaging
	// them into one flag that is mildly wrong twice.
	//
	// Capped, because it is the other window that grows without the agent choosing
	// to: measured over 400 exchanges it reached 8,030 tokens and was still
	// climbing. `chat_find` reaches what has scrolled off, as `journal_find` does.
	defaults: { budget: 350, anchor: "bottom", locked: true, volatile: "interactive", maxContent: 12_000 },
	tools: TOOLS,

	open(arg, win) {
		win.title = arg?.trim() || "user";
		render(win);
	},

	status() {
		return "";
	},

	async run(name, args, ctx) {
		if (name === "chat_find") {
			const query = String(args.query ?? "").trim();
			// The window says `you:`, so that is what the tool takes; the stored value
			// stays `agent`, which is what every front end reads.
			const who = args.who === "user" ? "user" : args.who === "you" || args.who === "agent" ? "agent" : undefined;
			if (!query && !who) return "the conversation window is already showing the latest of it";
			const turns = conversation(ctx.win);
			const found = turns.filter(
				(turn) => (!who || turn.who === who) && (!query || turn.text.toLowerCase().includes(query.toLowerCase())),
			);
			const terms = [query && `"${query}"`, who].filter(Boolean).join(" ");
			// A window of its own, so the conversation stays where it was. Filtering
			// it in place hid the last thing anybody said, which is the part being
			// answered.
			const win = await result(ctx, "chat", `chat ${terms}`, `find:${terms}`);
			replaceBuffer(
				win,
				found.length ? found.map((turn) => `${turn.id} ${speaker(turn.who)}: ${turn.text}`).join("\n\n") : `(nothing matches ${terms})`,
			);
			win.scroll = 0;
			return `${found.length} of ${turns.length} message(s) match ${terms} — in ${win.id}`;
		}

		if (name !== "chat_send") throw new Error(`chat: unknown tool '${name}'`);
		const message = String(args.text ?? "").trim();
		if (!message) throw new Error("chat_send needs a message");
		post(ctx.win, "agent", message, ctx.ws.data.step);
		// Speaking does not end the turn, and it used to. The argument for ending it
		// was that saying something is waiting for an answer — but that is a fact
		// about *conversations*, and this is a process with a pipe to a person. An
		// agent that must save everything it has to say for the end is an agent that
		// works in silence for two minutes and then reports; one that can say what
		// it is about to do, do it, and say how it went is the same agent with the
		// output unblocked. The turn ends the one way a turn has ever ended here: a
		// step that makes no calls at all.
		return `sent to the user (${message.length} chars)`;
	},
};
