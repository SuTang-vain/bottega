/** chat — the conversation with the user.
 *
 * Two-way: `viewport say` pushes the user's messages in from outside the loop,
 * `chat_say` sends one back. Pinned by default, so the task stays on screen
 * however far the agent has scrolled along the strip.
 */

import { Type, type Tool } from "@earendil-works/pi-ai";
import { push } from "../workspace.ts";
import type { AppDef } from "./index.ts";

/**
 * Where a message to the user goes.
 *
 * `viewport run` prints it inline; `viewport chat` renders it as a reply. The
 * app itself should not know which.
 */
let emit: (message: string) => void = (message) => console.log(`\nagent → user: ${message}\n`);

export function onSay(sink: (message: string) => void): void {
	emit = sink;
}

/** Deliver a message to the user from outside the chat app — `done` uses this. */
export function sayToUser(message: string): void {
	emit(message);
}

const TOOLS: Tool[] = [
	{
		name: "chat_say",
		description:
			"Send a message to the user. This is the only thing they see — actions and edits are invisible to them.",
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
		push(win, "[chat opened]");
	},

	status() {
		return "";
	},

	run(name, args, ctx) {
		if (name !== "chat_say") throw new Error(`chat: unknown tool '${name}'`);
		const message = String(args.text ?? "").trim();
		if (!message) throw new Error("chat_say needs a message");
		push(ctx.win, `agent: ${message}`);
		ctx.win.scroll = 0;
		// The window is the record; how a human sees it is the front end's business.
		emit(message);
		return `sent to the user (${message.length} chars)`;
	},
};
