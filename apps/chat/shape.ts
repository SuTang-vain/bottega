/** What the chat app's snapshot looks like, and how to tell one. Plain TS, so a test can ask without a page. */

export interface Turn {
	id: string;
	step: number;
	who: "user" | "agent";
	text: string;
	at?: number;
	/** The agent's markdown, rendered and made safe by the runtime. */
	html?: string;
}

export interface ChatData {
	turns: Turn[];
}

export const isChatData = (data: unknown): data is ChatData =>
	typeof data === "object" && data !== null && Array.isArray((data as ChatData).turns);
