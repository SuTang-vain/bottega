/** The person you are working for, as a chat service with one conversation in it.
 *
 * Every other backend is a proxy for something across a network. This one is a
 * proxy for a file in this process — `conversation.jsonl` beside the session —
 * and it exists to make one claim testable: that talking to the user and talking
 * to a Slack channel are the same act, and differ only in who is holding the
 * messages.
 *
 * What that buys is not the code it saves, which is little. It is that "somebody
 * said something to you" becomes one kind of event with one shape, whether they
 * said it in the terminal, in the GUI, or in a channel — which is the thing an
 * agent that lives in more than one place has to have.
 *
 * It is `solo`, so nothing here is ever named: `post <text>`, not `post user
 * <text>`. Speaking to the person is the most frequent thing the agent does all
 * session, and a channel name it has no choice about would be a tax on every
 * turn and a new way to send a message nowhere.
 */

import { append, conversation, type Turn } from "../../conversation.ts";
import type { Workspace } from "../../workspace.ts";
import type { Backend, Message } from "./backend.ts";
import { PAGE, renderMessages } from "./index.ts";

/** The one conversation. Named for the person, because that is who is in it. */
const ONE = "user";

/**
 * A turn, as a message.
 *
 * `you` and `user` are what the window has always called the two sides, and they
 * survive the move: a fresh model with no history did not recognise "agent" as
 * itself and greeted the same greeting six times, because its own replies read
 * like somebody else's. The label follows the voice the whole screen speaks in.
 */
export function asMessages(turns: Turn[]): Message[] {
	return turns.map((turn) => ({
		ts: turn.id,
		who: turn.who === "agent" ? "you" : "user",
		text: turn.text,
		...(turn.at ? { at: turn.at } : {}),
	}));
}

export const localBackend: Backend = {
	name: "chat",
	description: "your conversation with the user — the `you:` lines are what you have already said",
	solo: true,
	// The conversation's layout was argued out long before this app existed and
	// none of it changed: it cannot be closed, it is small by default, and it is
	// capped because it grows without the agent choosing to grow it.
	defaults: { budget: 350, locked: true, maxContent: 12_000, minContent: 120 },

	async channels() {
		return [{ id: ONE, name: ONE, member: true }];
	},

	async history(at: Workspace, _channel, limit) {
		const turns = conversation(at);
		return asMessages(limit > 0 ? turns.slice(-limit) : turns);
	},

	async post(at: Workspace, _channel, text) {
		append(at, "agent", text, at.data.step);
		// Nothing to warn about: there is no service to drop anything on the way.
		return undefined;
	},
};

/**
 * Post what the person said, and leave the window showing it.
 *
 * The other half of `post`, into the same log — but written by the front end
 * rather than by the agent, which is why it is here and not a verb. The append
 * and the repaint are one act: the window is the only way the agent ever sees
 * the conversation, so a message written without the window moving is a message
 * it cannot know about.
 *
 * Synchronous, unlike everything else in this file, because it is called from
 * the key-at-a-time path of a terminal front end. It can afford to be: the store
 * is a file in this process, and reading it is the one backend call in this
 * harness that never crosses a network.
 */
export function userSays(at: Workspace, text: string, step = 0): void {
	append(at, "user", text, step);
	const win = at.windows.find((w) => w.app === localBackend.name && w.state.primary === true);
	if (!win) return;
	const turns = conversation(at);
	const shown = turns.slice(-PAGE);
	renderMessages(win, asMessages(shown), {}, turns.length > shown.length);
	win.scroll = 0;
}

/**
 * Whether an action was the agent speaking to the person.
 *
 * Four places ask this — the loop, the replay, the front end's verbose stream,
 * and the benchmark's notion of a finished turn — and all four used to ask it by
 * comparing a tool name to `chat_send`. There is no such tool now: speaking is
 * the one dispatch action carrying a verb, so the question has to be asked of
 * both halves. In one function, because four copies of a string comparison is
 * how a rename silently stops a benchmark from counting anything.
 */
export function isSpeaking(
	action: { name: string; arguments?: Record<string, unknown> } | { tool: string; args?: string },
): boolean {
	if ("tool" in action)
		return action.tool === "app" && /\bchat\b/.test(action.args ?? "") && /\bpost\b/.test(action.args ?? "");
	if (action.name !== "app") return false;
	const args = action.arguments ?? {};
	return args.app === localBackend.name && /^\s*post\b/.test(String(args.input ?? ""));
}
