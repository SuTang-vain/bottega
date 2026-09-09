/** The chat app: the person you are working for, as a chat service with one
 * conversation in it.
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
 *
 * It is also the app that holds the session's conversation, which is a role
 * rather than a name: core asks whichever enabled app has one to take the
 * person's words, to say whether an action was the agent speaking, and for the
 * transcript. The log that answers all three is this app's state, in `log.ts`.
 */

import type { Backend, Message } from "@umwelt/channels/backend.ts";
import { channelsApp, PAGE, renderMessages } from "@umwelt/channels/index.ts";
import type { Workspace } from "@umwelt/core/app.ts";
import { type AppDef, type Conversation, type Turn, tailOf } from "@umwelt/core/app.ts";
import { append, conversation } from "./log.ts";

const NAME = "chat";

/** The one conversation. Named for the person, because that is who is in it. */
const ONE = "user";

/**
 * A turn, as a message.
 *
 * `who` is the backend's vocabulary, not the log's: a channels window shows
 * `agent (you):` for the agent — named as what it is and as itself, so no line
 * is ambiguous about either — and `user` for the person, and the log says
 * `agent` and `user`. The id doubles as the timestamp because a turn has no
 * other stable name a reply could point at.
 */
function asMessages(turns: Turn[]): Message[] {
	return turns.map((turn) => ({
		ts: turn.id,
		who: turn.who === "agent" ? "agent (you)" : "user",
		text: turn.text,
		...(turn.at ? { at: turn.at } : {}),
	}));
}

const localBackend: Backend = {
	name: NAME,
	label: "Chat",
	about: "Your conversation with the agent.",
	description: "your conversation with the user — the `agent (you):` lines are what you have already said",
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
 * The person said something.
 *
 * Into the log first, then onto the window the agent reads, drawn the way the
 * app draws it — the same render `post` and `refresh` use, so a line the person
 * typed and a line the agent fetched look identical, and the window's own
 * anchoring and scrolling apply to both. Nothing else writes into this window.
 * Nothing to draw on is not an error: the log has it, and the window will show
 * it when one is opened.
 */
function hear(at: Workspace, text: string, step: number): void {
	append(at, "user", text, step);
	const win = at.windows.find((w) => w.app === NAME && w.primary === true);
	if (!win) return;
	// A session from before this format titled the window "user"; the window
	// is named by its app alone.
	win.title = "";
	const turns = conversation(at);
	const shown = turns.slice(-PAGE);
	renderMessages(win, asMessages(shown), {}, turns.length > shown.length);
	win.scroll = 0;
}

/** Whether an action is the agent posting to the person. */
function said(action: { name: string; arguments?: Record<string, unknown> }): boolean {
	if (action.name !== "app") return false;
	const args = action.arguments ?? {};
	return args.app === NAME && /^\s*post\b/.test(String(args.input ?? ""));
}

const role: Conversation = { speak: `\`app(${NAME}, "post …")\``, hear, said, turns: conversation };

export const chat = {
	...channelsApp(localBackend),
	openAtStart: ONE,
	conversation: role,
	// Two readings of one conversation. `turns` is the log, for the person's
	// screen; `lines` is the buffer, for the agent's — the very lines the model
	// reads, so that screen shows what was shown. A recorded frame carries the
	// turns as they stood, put there by `record`; the live window reads the log.
	snapshot(win, _view, ws) {
		const lines = tailOf(win.lines).lines;
		const more = win.state.more === true;
		if (Array.isArray(win.state.turns)) return { turns: win.state.turns as Turn[], lines, more };
		if (!ws) return { lines, more };
		return { turns: conversation(ws), lines, more };
	},
	// The conversation goes into a recording, for this window only. It left
	// window state so that `workspace.json` — rewritten whole on every save —
	// would stop carrying it. A frame is the opposite kind of file: an
	// append-only archive whose job is that a recorded step can be reconstructed
	// exactly, and one that cannot show what was said is a recording of a
	// conversation with the conversation missing.
	record(win, ws) {
		return { ...structuredClone(win.state), turns: conversation(ws) };
	},
} satisfies AppDef;
