/** The chat app: the channels app, wired to the conversation with the person.
 *
 * The same one line `slack-app.ts` is, and that is the claim being made — that
 * the conversation with the user is a chat service like any other, with one
 * conversation in it and no network under it.
 */

import { conversation } from "../../conversation.ts";
import { type AppDef, tailOf } from "../index.ts";
import { channelsApp } from "./index.ts";
import { localBackend } from "./local.ts";

export const chat = {
	...channelsApp(localBackend),
	// The conversation is a log beside the workspace, so a person's view of it
	// is the log, as turns. A window with no workspace behind it — a replayed
	// frame — shows what the model was shown: the buffer.
	snapshot(win, _view, ws) {
		if (!ws) return { lines: tailOf(win.lines).lines };
		return { turns: conversation(ws) };
	},
} satisfies AppDef;
