/** What a tracker holds. No core in here, so an app's view can share the types without pulling core into a page. */

/** Who is acting: the agent, or the person it works for. Core's `Actor`, spelled here so the view needs no core. */
export type Actor = "agent" | "user";

export type Status = "todo" | "doing" | "done" | "dropped";

export interface Item {
	id: string;
	text: string;
	status: Status;
	/** The concrete check that decides it is really done. Kept on screen until it is. */
	acceptance: string;
	/** How it came out, for a done item; why, for a dropped one. */
	note: string;
	/** Who touched it last. */
	by: Actor;
	/** Unix seconds, last change. */
	at: number;
}

export const MARK: Record<Status, string> = { todo: "☐", doing: "●", done: "☑", dropped: "⊗" };
