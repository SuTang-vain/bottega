/** What the agent is doing, said the way a person would say it. */

type Say = (a: Record<string, unknown>) => [string, unknown];

/** The tools the prompt teaches by their bare names, and the window controls. */
const BARE: Record<string, Say> = {
	sh: (a) => ["Running", a.command],
	read: (a) => ["Reading", a.path],
	write: (a) => ["Writing", a.path],
	edit: (a) => ["Editing", a.path],
	ls: (a) => ["Browsing", a.path ?? "the working directory"],
	glob: (a) => ["Looking for", a.glob ?? a.pattern],
	grep: (a) => ["Searching for", a.pattern],
	think: () => ["Thinking", ""],
	scroll_window: () => ["Scrolling a window", ""],
	resize: () => ["Resizing a window", ""],
	close: () => ["Closing a window", ""],
	focus: () => ["Focusing a window", ""],
	open: (a) => ["Opening", a.app],
};

/** A verb of an app, by its name alone: what a `<app>_<verb>` tool is doing. */
const VERBS: Record<string, string> = {
	post: "Posting in",
	reply: "Replying in",
	find: "Searching",
	list: "Listing",
	refresh: "Re-reading",
	add: "Adding to",
	update: "Updating",
	remove: "Removing from",
	edit: "Rewording in",
	start: "Starting an item in",
	done: "Finishing an item in",
	drop: "Dropping an item in",
	reopen: "Reopening an item in",
	expand: "Expanding",
	join: "Joining in",
	thread: "Opening a thread in",
};

/** The one string argument worth showing beside the verb. */
function gist(a: Record<string, unknown>): string {
	for (const key of ["text", "query", "channel", "id", "entry", "note"]) {
		const value = a[key];
		if (typeof value === "string" && value) return value;
	}
	return "";
}

/**
 * `conversation` is the app the person talks through, so a post there reads
 * as a reply. Tools are `<app>_<verb>` or the text door `app(app, input)`,
 * and both say the same thing for the same verb.
 */
export function saying(busy: BottegaDoing, conversation: string | undefined): { verb: string; detail: string } {
	if (!busy.action) return { verb: "Thinking", detail: busy.text?.match(/· ([\d.]+k? chars)$/)?.[1] ?? "" };
	const a = busy.arguments ?? {};
	let app = "";
	let verb = "";
	let detail = "";
	const bare = BARE[busy.action];
	if (bare) {
		const [said, what] = bare(a);
		return {
			verb: said,
			detail: String(what ?? "")
				.replace(/\s+/g, " ")
				.trim(),
		};
	}
	if (busy.action === "app") {
		app = String(a.app ?? "");
		const [first = "", ...rest] = String(a.input ?? "")
			.trim()
			.split(/\s+/);
		verb = first;
		detail = rest.join(" ");
	} else {
		const at = busy.action.indexOf("_");
		app = at < 0 ? busy.action : busy.action.slice(0, at);
		verb = at < 0 ? "" : busy.action.slice(at + 1);
		detail = gist(a);
	}
	if (verb === "post" && app === conversation) return { verb: "Sending a reply", detail: "" };
	const said = VERBS[verb] ? `${VERBS[verb]} ${app}` : `${app}: ${verb || "…"}`;
	return { verb: said, detail: detail.replace(/\s+/g, " ").trim() };
}
