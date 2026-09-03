/** The conversation: what the person and the agent have said to each other.
 *
 * It used to be an array in `win.state.turns`, which put it inside
 * `workspace.json` — a file rewritten *whole* on every save. So keeping a long
 * conversation cost a full re-serialisation of the entire workspace on every
 * message, and "keep everything" had a ceiling in write cost rather than in
 * policy. That is the wrong place for the ceiling: a project's record is meant
 * to outlast any one sitting, and throwing away the oldest is the one thing that
 * cannot be undone.
 *
 * So it is an append-only log beside the session, like `usage.jsonl` and
 * `frames.jsonl` before it. A message costs one line appended and nothing else
 * is touched.
 *
 * ## It is not app state any more, and that is the point
 *
 * The chat *window* is now a rendering of this, the way a `channels` window is a
 * rendering of a channel that lives in Slack. That makes the conversation the
 * first thing in this harness whose store is outside the workspace *and* inside
 * the machine, which is exactly the shape a local chat backend needs: an app
 * that projects something it does not own.
 *
 * It also un-crosses a wire. A front end used to reach into an app's private
 * window state to read the transcript — defensible while the window *was* the
 * conversation, and a layering violation the moment it is not. Both faces now
 * read the same log: the agent through a window budgeted like any other, the
 * person through their own scrollback.
 *
 * TODO: every read parses the whole file. That is a few milliseconds for a few
 * thousand turns and nothing to fix yet, but the shape that replaces it is a
 * tail read for `recent` and an index for `find`, not a cache — a cache here
 * would go stale exactly when a second writer appears, which is the case this
 * whole change exists to make possible.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Workspace } from "./workspace.ts";

/** One message. Both faces read these; neither reads the rendering. */
export interface Turn {
	/** `m3`. Stable, so a front end can ask for what came after what it has. */
	id: string;
	step: number;
	who: "user" | "agent";
	text: string;
	/** Seconds since the epoch. Recorded, not rendered — the screen has no room. */
	at?: number;
}

function pathOf(ws: Workspace): string {
	return join(ws.root, "conversation.jsonl");
}

/**
 * The whole conversation, oldest first.
 *
 * A line that will not parse is skipped rather than thrown on. This is a log:
 * one torn write at the end of a killed process must not take the other four
 * hundred messages with it.
 */
export function conversation(ws: Workspace): Turn[] {
	const path = pathOf(ws);
	if (!existsSync(path)) return adopt(ws);
	const turns: Turn[] = [];
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const turn = JSON.parse(line) as Turn;
			if (turn && typeof turn.text === "string") turns.push(turn);
		} catch {
			// A half-written last line. Everything before it is still a record.
		}
	}
	return turns;
}

/**
 * A conversation that predates the log, still in the window it used to live in.
 *
 * Sessions are kept on disk and are meant to outlast a change like this, so a
 * project you were mid-conversation with must not lose what was said because the
 * store moved.
 *
 * Reading it does not write it. `blit list` opens every session in a project to
 * print its first line, and a read command that leaves a new file in forty
 * directories is not a read command. The move happens on the first message
 * instead, which is the first moment the old array would otherwise be wrong.
 */
function adopt(ws: Workspace): Turn[] {
	const win = ws.windows.find((w) => w.app === "chat" && Array.isArray(w.state.turns));
	return (win?.state.turns ?? []) as Turn[];
}

/** Add a message, and answer with it. */
export function append(ws: Workspace, who: Turn["who"], text: string, step: number): Turn {
	const path = pathOf(ws);
	const before = conversation(ws);
	// The first write is also the migration: everything the window was still
	// holding goes down before the new message, so the log is the whole record
	// and not just the part that happened after the change.
	if (!existsSync(path) && before.length) {
		appendFileSync(path, `${before.map((turn) => JSON.stringify(turn)).join("\n")}\n`);
		for (const win of ws.windows) if (win.app === "chat") delete win.state.turns;
	}
	const turn: Turn = { id: `m${before.length + 1}`, step, who, text, at: Math.floor(Date.now() / 1000) };
	appendFileSync(path, `${JSON.stringify(turn)}\n`);
	return turn;
}
