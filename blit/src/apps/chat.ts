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
import { appState, type AppDef } from "./index.ts";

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
function render(win: WindowState): void {
	const turns = conversation(win);
	if (!turns.length) return replaceBuffer(win, "[chat opened]");
	replaceBuffer(win, turns.map((turn) => `${turn.who}: ${turn.text}`).join("\n\n"));
}

/** Post what the person said. The other half of `chat_say`, into the same state. */
export function userSays(win: WindowState, text: string, step = 0): void {
	post(win, "user", text, step);
}

const TOOLS: Tool[] = [
	{
		name: "chat_say",
		description:
			"Send a message to the user, and hand the turn back to them. This is the only thing they ever see — " +
			"your actions, your edits and your reasoning are all invisible from their side. Say it when the work " +
			"is done, or when you need an answer to go on; to keep something for yourself instead, write a note.",
		parameters: Type.Object({ text: Type.String({ description: "The message." }) }),
	},
];

export const chat: AppDef = {
	name: "chat",
	summary: "the conversation with the user; pinned, so the task is always on screen",
	defaults: { budget: 350, anchor: "bottom", pinned: true },
	tools: TOOLS,

	open(arg, win) {
		win.title = arg?.trim() || "user";
		render(win);
	},

	status() {
		return "";
	},

	run(name, args, ctx) {
		if (name !== "chat_say") throw new Error(`chat: unknown tool '${name}'`);
		const message = String(args.text ?? "").trim();
		if (!message) throw new Error("chat_say needs a message");
		post(ctx.win, "agent", message, ctx.ws.data.step);
		// And saying it hands the floor back. Speaking to someone and not waiting
		// for their answer is not a thing conversations do — an agent that said its
		// piece and was asked for another step had nothing new to look at, so it
		// said the same thing again, and again. To keep something without handing
		// over, `note_add` is the tool: a note is written to yourself.
		ctx.ws.data.finished = true;
		return `sent to the user (${message.length} chars)`;
	},
};
