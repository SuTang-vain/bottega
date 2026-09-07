/** What the agent is doing, said the way a person would say it. */

type Say = (a: Record<string, unknown>) => [string, unknown];
const SAYS: Record<string, Say> = {
	sh: (a) => ["Running", a.command],
	read: (a) => ["Reading", a.path],
	write: (a) => ["Writing", a.path],
	edit: (a) => ["Editing", a.path],
	ls: (a) => ["Browsing", a.path ?? "the working directory"],
	glob: (a) => ["Looking for", a.glob ?? a.pattern],
	grep: (a) => ["Searching for", a.pattern],
	think: () => ["Thinking", ""],
	app: (a) => {
		const input = String(a.input ?? "").trim();
		const [verb, ...rest] = input.split(/\s+/);
		const detail = rest.join(" ");
		if (verb === "post")
			return a.app === "chat" ? ["Sending a reply", ""] : [`Posting in ${a.app}`, detail.split(/\s+/)[0] ?? ""];
		if (verb === "find") return ["Searching for", detail];
		if (verb === "open") return [`Opening in ${a.app}`, detail];
		if (verb === "add") return [`Adding to ${a.app}`, detail];
		if (verb === "done" || verb === "start" || verb === "drop")
			return [`Marking an item ${verb === "start" ? "started" : verb}`, detail.split(/\s+/)[0] ?? ""];
		return [`${a.app}: ${verb || "…"}`, detail];
	},
	note_add: (a) => ["Noting", a.text],
	note_update: () => ["Rewriting a note", ""],
	note_remove: () => ["Dropping a note", ""],
	scroll_window: () => ["Scrolling a window", ""],
	resize: () => ["Resizing a window", ""],
	close: () => ["Closing a window", ""],
	focus: () => ["Focusing a window", ""],
};

export function saying(busy: BlitDoing): { verb: string; detail: string } {
	if (busy.action) {
		const say = SAYS[busy.action];
		const [verb, detail] = say ? say(busy.arguments ?? {}) : [busy.action, ""];
		return {
			verb,
			detail: String(detail ?? "")
				.replace(/\s+/g, " ")
				.trim(),
		};
	}
	return { verb: "Thinking", detail: busy.text?.match(/· ([\d.]+k? chars)$/)?.[1] ?? "" };
}
