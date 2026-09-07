/** The chat, for a person: the conversation itself, on their screen; a line on the agent's.
 *
 * The panel is the whole of the person's side of the chat: what was said, what
 * the agent is doing right now, and the box you type into. What it draws is the
 * app's own state — the turns — and what the runtime lends it through `host`:
 * the asides, the busy line, and the act of speaking, which is the conversation
 * role and may be a command to the runtime rather than a message.
 */

import type { AppView, Host, PanelProps } from "@umwelt/view/index.ts";
import { type FormEvent, useLayoutEffect, useMemo, useRef } from "react";
import "./view.css";
import { type ChatData, isChatData, type Turn } from "./shape.ts";

type Entry =
	| { id: string; at: number; turn: Turn; note: null }
	| { id: string; at: number; turn: null; note: Host["notes"][number] };

function Turns({ turns, host, frozen }: { turns: Turn[]; host: Host; frozen: boolean }) {
	const box = useRef<HTMLDivElement>(null);
	// Follows the conversation only while the reader is at its end: somebody
	// scrolled up to reread is not yanked back down by the next word.
	const atBottom = useRef(true);
	const entries = useMemo<Entry[]>(() => {
		const notes = host.notes.filter((item) => !frozen || item.after <= turns.length);
		return [
			...turns.map((turn, index): Entry => ({ id: turn.id, at: index + 1, turn, note: null })),
			...notes.map((note): Entry => ({ id: note.id, at: note.after + 0.5, turn: null, note })),
		].sort((a, b) => a.at - b.at);
	}, [turns, host.notes, frozen]);
	useLayoutEffect(() => {
		const el = box.current;
		if (el && atBottom.current) el.scrollTop = el.scrollHeight;
	});
	return (
		// Clicks are caught here for the links in the agent's markdown, which is
		// rendered HTML rather than elements of this tree.
		// biome-ignore lint/a11y/noStaticElementInteractions: a click catcher for rendered links
		// biome-ignore lint/a11y/useKeyWithClickEvents: the links themselves take the keyboard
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
				if (url) host.openExternal(url);
			}}
		>
			{entries.map((entry) =>
				entry.turn ? (
					entry.turn.who === "user" ? (
						<div className="turn user" key={entry.id}>
							{entry.turn.text}
						</div>
					) : (
						<div
							// biome-ignore lint/security/noDangerouslySetInnerHtml: the runtime rendered and escaped it
							dangerouslySetInnerHTML={{ __html: entry.turn.html ?? entry.turn.text }}
							className="turn agent"
							key={entry.id}
						/>
					)
				) : (
					<div className="turn note" key={entry.id}>
						{entry.note.text}
					</div>
				),
			)}
		</div>
	);
}

function Busy({ busy, host }: { busy: NonNullable<Host["busy"]>; host: Host }) {
	return (
		<div className="doing">
			<span className="pulse" />
			<span className="act">
				<span className="tool">{busy.verb}</span>
				{busy.detail ? <span className="dim">{busy.detail}</span> : null}
			</span>
			<button type="button" className="btn btn-ghost stop" onClick={() => host.interrupt()}>
				Stop
			</button>
		</div>
	);
}

/** The box you type into. Enter sends; Shift-Enter is a newline; it grows with what is in it. */
function Composer({ host }: { host: Host }) {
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
		host.say(text);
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
			<button type="submit" className="icon send" title="Send  ⏎" aria-label="Send">
				<svg viewBox="0 0 16 16" aria-hidden="true">
					<path d="M8 13V3.6M3.9 7.7 8 3.5l4.1 4.2" />
				</svg>
			</button>
		</form>
	);
}

function Panel({ data, host, frozen }: PanelProps<ChatData>) {
	return (
		<div className="chat">
			<Turns turns={data.turns} host={host} frozen={frozen} />
			{host.busy && !frozen ? <Busy busy={host.busy} host={host} /> : null}
			<Composer host={host} />
		</div>
	);
}

export const view: AppView<ChatData> = {
	is: isChatData,
	Window({ data }) {
		return <div className="stub">{`${data.turns.length} message(s), in the conversation`}</div>;
	},
	Panel,
	fills: true,
};
