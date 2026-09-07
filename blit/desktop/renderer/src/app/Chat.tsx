/** The conversation: what was said, what the agent is doing now, and the composer. */

import { type FormEvent, useLayoutEffect, useMemo, useRef } from "react";
import { Button, IconButton } from "../ui/Button.tsx";
import { Send } from "../ui/glyphs.tsx";

type Entry =
	| { id: string; at: number; turn: BlitTurn; note: null }
	| { id: string; at: number; turn: null; note: Extract<BlitFeedItem, { kind: "note" }> };

export function Turns({
	turns,
	feed,
	viewing,
	busy,
}: {
	turns: BlitTurn[];
	feed: BlitFeedItem[];
	viewing: number | null;
	busy: BlitDoing | null;
}) {
	const box = useRef<HTMLDivElement>(null);
	// Follows the conversation only while the reader is at its end: somebody
	// scrolled up to reread is not yanked back down by the next word.
	const atBottom = useRef(true);
	const entries = useMemo<Entry[]>(() => {
		const notes = feed
			.filter((item): item is Extract<BlitFeedItem, { kind: "note" }> => item.kind === "note")
			.filter((item) => viewing == null || item.after <= turns.length);
		return [
			...turns.map((turn, index): Entry => ({ id: turn.id, at: index + 1, turn, note: null })),
			...notes.map((note): Entry => ({ id: note.id, at: note.after + 0.5, turn: null, note })),
		].sort((a, b) => a.at - b.at);
	}, [turns, feed, viewing]);
	useLayoutEffect(() => {
		const el = box.current;
		if (el && atBottom.current) el.scrollTop = el.scrollHeight;
	});
	return (
		<>
			{/* Clicks are caught here for the links in the agent's markdown, which is
			    rendered HTML rather than elements of this tree. */}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: a click catcher for rendered links */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: the links themselves take the keyboard */}
			<div
				className="turns"
				ref={box}
				onScroll={(event) => {
					const el = event.currentTarget;
					atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
				}}
				onClick={(event) => {
					const link = event.target instanceof Element ? event.target.closest("a[data-url]") : null;
					const url = link?.getAttribute("data-url");
					if (url) void window.blit.openExternal(url);
				}}
			>
				{entries.map((entry) =>
					entry.turn ? (
						entry.turn.who === "user" ? (
							<div className="turn user" key={entry.id}>
								{entry.turn.text}
							</div>
						) : (
							// The main process rendered the markdown and escaped what it had to.
							// biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised there, by `markdown.js`
							<div className="turn agent" key={entry.id} dangerouslySetInnerHTML={{ __html: entry.turn.html ?? "" }} />
						)
					) : (
						<div className="turn note" key={entry.id}>
							{entry.note.note}
						</div>
					),
				)}
			</div>
			{busy && viewing == null ? <Busy busy={busy} /> : null}
		</>
	);
}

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
		return [`${a.app}: ${verb || "…"}`, detail];
	},
	note_add: (a) => ["Noting", a.text],
	note_update: () => ["Rewriting a note", ""],
	note_remove: () => ["Dropping a note", ""],
	task_add: (a) => ["Planning", a.text],
	task_update: (a) => ["Marking a task", a.status],
	scroll_window: () => ["Scrolling a window", ""],
	resize: () => ["Resizing a window", ""],
	close: () => ["Closing a window", ""],
	focus: () => ["Focusing a window", ""],
};

/** What the agent is doing, said the way a person would say it. */
function saying(busy: BlitDoing): [string, string] {
	if (busy.action) {
		const say = SAYS[busy.action];
		const [verb, detail] = say ? say(busy.arguments ?? {}) : [busy.action, ""];
		return [
			verb,
			String(detail ?? "")
				.replace(/\s+/g, " ")
				.trim(),
		];
	}
	return ["Thinking", busy.text?.match(/· ([\d.]+k? chars)$/)?.[1] ?? ""];
}

function Busy({ busy }: { busy: BlitDoing }) {
	const [verb, detail] = saying(busy);
	return (
		<div className="doing">
			<span className="pulse" />
			<span className="act">
				<span className="tool">{verb}</span>
				{detail ? <span className="dim">{detail}</span> : null}
			</span>
			<Button kind="ghost" className="stop" onClick={() => void window.blit.interrupt()}>
				Stop
			</Button>
		</div>
	);
}

/** The box you type into. Enter sends; Shift-Enter is a newline; it grows with what is in it. */
export function Composer({ onSend }: { onSend: (text: string) => void }) {
	const input = useRef<HTMLTextAreaElement>(null);
	const grow = () => {
		const el = input.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.min(180, el.scrollHeight)}px`;
	};
	const submit = (event?: FormEvent) => {
		event?.preventDefault();
		const el = input.current;
		const text = el?.value.trim() ?? "";
		if (!el || !text) return;
		onSend(text);
		el.value = "";
		grow();
	};
	return (
		<form className="composer" id="composer" onSubmit={submit}>
			<textarea
				id="input"
				ref={input}
				rows={1}
				placeholder="Say something…"
				spellCheck={false}
				onInput={grow}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing || event.keyCode === 229) return;
					if (event.key === "Enter" && !event.shiftKey) {
						event.preventDefault();
						submit();
					}
				}}
			/>
			<IconButton className="send" title="Send  ⏎" type="submit">
				<Send />
			</IconButton>
		</form>
	);
}
