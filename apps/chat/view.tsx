/** The chat's window on the agent's screen. The conversation itself is the person's screen, drawn by the runtime. */

import type { AppView } from "@umwelt/view/index.ts";

export interface Turn {
	id: string;
	step: number;
	who: "user" | "agent";
	text: string;
	at?: number;
	html?: string;
}

export interface ChatData {
	turns: Turn[];
}

export const view: AppView<ChatData> = {
	is: (data): data is ChatData => typeof data === "object" && data !== null && Array.isArray((data as ChatData).turns),
	Window({ data }) {
		return <div className="stub">{`${data.turns.length} message(s), in the conversation`}</div>;
	},
};
