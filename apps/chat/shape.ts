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
	/** The window's buffer: the conversation as the model reads it, `[n] hh:mm who: text` a line. */
	lines?: string[];
	/** Whether the buffer starts in the middle: messages before `[1]` that `chat_find` reaches. */
	more?: boolean;
}

export const isChatData = (data: unknown): data is ChatData =>
	typeof data === "object" && data !== null && Array.isArray((data as ChatData).turns);
