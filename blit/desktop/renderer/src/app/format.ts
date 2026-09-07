/** Numbers as the page says them. */

/** `1.2k`, `64k`, `804`: a token count at the precision that reads. */
export function tokens(n: number): string {
	return n >= 10000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/** When a chat was last touched, in as few characters as the rail can spare. */
export function when(at: number): string {
	if (!at) return "";
	const days = (Date.now() - at) / 86400000;
	if (days < 1) return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	if (days < 7) return `${Math.floor(days)}d`;
	return new Date(at).toLocaleDateString([], { month: "numeric", day: "numeric" });
}

/** The conversation, as the chat window projects it. */
export function turnsOf(windows: BlitWindow[] | null | undefined): BlitTurn[] | null {
	const chat = windows?.find((win) => win.app === "chat");
	const data = chat?.data;
	return typeof data === "object" && data !== null && "turns" in data ? (data as { turns: BlitTurn[] }).turns : null;
}

/** The turns a person had seen by the time step `step` was taken. */
export function turnsAt(turns: BlitTurn[], step: number): BlitTurn[] {
	const at = step - 1;
	return turns.filter((turn) => turn.step < at || (turn.step === at && turn.who === "user"));
}
