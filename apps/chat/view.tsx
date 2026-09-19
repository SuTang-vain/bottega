/** The chat, for a person: the conversation itself, on their screen; a line on the agent's.
 *
 * The panel is the whole of the person's side of the chat: what was said, what
 * the agent is doing right now, and the box you type into. What it draws is the
 * app's own state — the turns — and what the runtime lends it through `host`:
 * the asides, the busy line, and the act of speaking, which is the conversation
 * role and may be a command to the runtime rather than a message.
 */

import { Button, IconButton } from "@bottega/ui/Button.tsx";
import { Textarea } from "@bottega/ui/Field.tsx";
import { Send } from "@bottega/ui/glyphs.tsx";
import type { AppView, Host, PanelProps, WindowProps } from "@bottega/ui/view.ts";
import { useSame } from "@bottega/ui/view.ts";
import { type FormEvent, useLayoutEffect, useMemo, useRef } from "react";
import "./view.css";
import { type ChatData, isChatData, type Turn } from "./shape.ts";

type Entry =
	| { id: string; at: number; turn: Turn; note: null }
	| { id: string; at: number; turn: null; note: Host["notes"][number] };

const sameTurns = (a: Turn[], b: Turn[]) =>
	a.length === b.length &&
	a.every((turn, at) => {
		const other = b[at];
		return other?.id === turn.id && other.who === turn.who && other.text === turn.text && other.html === turn.html;
	});

function Turns({ turns: given, host }: { turns: Turn[]; host: Host }) {
	const box = useRef<HTMLDivElement>(null);
	// Follows the conversation only while the reader is at its end: somebody
	// scrolled up to reread is not yanked back down by the next word.
	const atBottom = useRef(true);
	// The snapshot arrives whole each tick, so its `turns` is a new array every
	// time; the entries are rebuilt only when a turn actually changed.
	const turns = useSame(given, sameTurns);
	const entries = useMemo<Entry[]>(() => {
		return [
			...turns.map((turn, index): Entry => ({ id: turn.id, at: index + 1, turn, note: null })),
			...host.notes.map((note): Entry => ({ id: note.id, at: note.after + 0.5, turn: null, note })),
		].sort((a, b) => a.at - b.at);
	}, [turns, host.notes]);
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
			<Button kind="ghost" small className="stop" onClick={() => host.interrupt()}>
				Stop
			</Button>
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
			<Textarea
				id="input"
				ref={input}
				rows={1}
				placeholder="Say something…"
				onInput={grow}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing || event.keyCode === 229) return;
					if (event.key === "Enter" && !event.shiftKey) {
						event.preventDefault();
						submit();
					}
				}}
			/>
			<IconButton type="submit" className="send" title="Send  ⏎">
				<Send />
			</IconButton>
		</form>
	);
}

function Panel({ data, host }: PanelProps<ChatData>) {
	return (
		<div className="chat">
			<Turns turns={data.turns} host={host} />
			{host.busy ? <Busy busy={host.busy} host={host} /> : null}
			<Composer host={host} />
		</div>
	);
}

/** A line of the buffer as the model reads it, with its handle, clock and speaker picked out. */
const LINE = /^\[(\d+)\] (\d\d:\d\d) ([^:]+): (.*)$/;
/** The same line before it carried a handle and a clock: a session from before this format. */
const BARE = /^(user|you|agent|agent \(you\)): (.*)$/;

/** The parts of a line, or nothing for a continuation line or a rule. */
function parse(line: string): { handle: string; who: string; text: string } | null {
	const m = LINE.exec(line);
	if (m) {
		const [, n, at, who = "", text = ""] = m;
		return { handle: `[${n}] ${at}`, who, text };
	}
	const b = BARE.exec(line);
	if (b) {
		const [, who = "", text = ""] = b;
		return { handle: "", who, text };
	}
	return null;
}

/**
 * The window on the agent's screen: the block as the prompt carries it, a line
 * a line. Only the lines that reached the prompt are drawn; that is the point
 * of this side — the person's screen shows the whole conversation, and the
 * model sees a window onto it that a tight budget trims from the top. The card
 * says how much was trimmed; what is drawn here is the slice itself, and a
 * line of chrome when the buffer starts in the middle. A line is drawn as one
 * line — cut off, not wrapped — because the shape of what the model reads
 * matters more here than reading it.
 */
function Window({ win, data }: WindowProps<ChatData>) {
	const all = data.lines ?? [];
	if (!all.length) return <div className="stub">Nothing in the window yet</div>;
	// `view` counts from 1 into the whole buffer; the snapshot may hold only its tail.
	const dropped = Math.max(0, win.view.total - all.length);
	const lines = all.slice(Math.max(0, win.view.from - 1 - dropped), Math.max(0, win.view.to - dropped));
	// A buffer from before lines carried handles has no column for them.
	const bare = !lines.some((line) => LINE.test(line));
	return (
		<div className={`chat-lines${bare ? " bare" : ""}`}>
			{data.more ? (
				<div className="chat-line mark">
					<span className="handle" />
					<span className="who" />
					<span className="text">⋯ earlier messages before [1]</span>
				</div>
			) : null}
			{lines.map((line, index) => {
				const part = parse(line);
				const key = `${index}:${line}`;
				if (!part) {
					// A message's second line, or the date rule: what the model reads
					// in the same place, with no name of its own.
					const rule = line.startsWith("──");
					return (
						<div className={rule ? "chat-line rule" : "chat-line cont"} key={key}>
							<span className="handle" />
							<span className="who" />
							<span className="text">{line}</span>
						</div>
					);
				}
				const agent = part.who.startsWith("agent") || part.who === "you";
				return (
					<div className={`chat-line who-${agent ? "agent" : "user"}`} key={key}>
						<span className="handle">{part.handle}</span>
						<span className="who">{`${part.who}:`}</span>
						<span className="text">{part.text}</span>
					</div>
				);
			})}
		</div>
	);
}

export const view: AppView<ChatData> = {
	is: isChatData,
	Window,
	Panel,
	fills: true,
};
