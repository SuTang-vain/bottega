/** What core asks of apps by role rather than by name.
 *
 * Core has no idea which app the person talks through, or which one keeps what
 * the agent learns. It knows that a session has at most one of each, and it
 * finds them by asking every enabled app whether it plays the part. Naming
 * `chat` and `notes` here worked until the day a second conversation app
 * existed — and made both of them something core had to know about, which is
 * exactly what an app is not supposed to be.
 */

import { type Action, type AppDef, ctxOf, getApp, type Turn } from "./app.ts";
import type { Workspace } from "./workspace.ts";

/** The enabled app that holds the conversation with the person, if any. */
export function conversationApp(apps: string[]): AppDef | undefined {
	return apps.map(getApp).find((app) => app.conversation);
}

/** The enabled app that keeps findings, if any. */
export function memoryApp(apps: string[]): AppDef | undefined {
	return apps.map(getApp).find((app) => app.keep);
}

/**
 * The person said something: into the conversation, where the agent will read
 * it. Throws when no enabled app holds one, because words that go nowhere are
 * the one failure a runtime must not be quiet about.
 */
export function personSays(ws: Workspace, text: string, step = ws.data.step): void {
	const app = conversationApp(ws.data.config.apps);
	if (!app?.conversation) throw new Error("this workspace has no conversation — enable an app that holds one");
	app.conversation.hear(text, { ...ctxOf(ws, "user", app), step });
	// What the agent says next answers this; whether it has spoken starts over.
	ws.data.spoke = false;
}

/** Whether an action was the agent speaking to the person. */
export function isSpeaking(apps: string[], action: Pick<Action, "name" | "arguments">): boolean {
	return conversationApp(apps)?.conversation?.said(action) ?? false;
}

/** Everything said in this workspace's conversation, or nothing if it has none. */
export function transcript(ws: Workspace): Turn[] {
	return conversationApp(ws.data.config.apps)?.conversation?.turns(ws) ?? [];
}

/**
 * The first thing the person said, on one line and cut to `limit` characters:
 * what a session is listed as, wherever sessions are listed.
 */
export function openingLine(ws: Workspace, limit: number): string {
	const said = transcript(ws).find((turn) => turn.who === "user")?.text ?? "";
	return said.replace(/\s+/g, " ").slice(0, limit);
}
