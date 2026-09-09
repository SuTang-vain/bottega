/** The frame: a rail of chats, a conversation, the agent's screen, and what sits over them.
 *
 * There is no local model of the session. Every state arrives whole from the
 * main process and this tree's whole job is to look like it. What is kept here
 * is what the person did to the page: which step they are looking at, which
 * dialog is up, how wide the columns are.
 */

import { Button } from "@umwelt/ui/Button.tsx";
import type { Host } from "@umwelt/ui/view.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatSheet, type Target } from "../sheets/ChatSheet.tsx";
import { useKeys } from "../sheets/keys.ts";
import { Settings, type SettingsRequest } from "../sheets/Settings.tsx";
import { appLabel, refreshChats, useBlitState, useChats, useCommand, useShelf, useStored } from "../state.ts";
import { Doc, inspectRoles, inspectTitle } from "./Doc.tsx";
import { FrameStrip } from "./FrameStrip.tsx";
import { turnsOf } from "./format.ts";
import { Meter } from "./Meter.tsx";
import { Rail } from "./Rail.tsx";
import { Screen } from "./Screen.tsx";
import { Status } from "./Status.tsx";
import { saying } from "./saying.ts";
import { Toolbar } from "./Toolbar.tsx";
import { viewFor } from "./views.ts";

/**
 * The chat list folds; the conversation and the screen do not. Those two are
 * the app — one is the half you are in and the other is the half you are
 * watching — and a pane you can lose the whole point of the app behind is a
 * setting nobody wants twice. The widths are yours.
 */
interface Layout {
	rail: number;
	/** `null` is "half of what is left", which follows the window as it resizes. */
	conversation: number | null;
	noRail: boolean;
}
// The key is versioned so a changed default reaches somebody who already has a
// width remembered — this is the only way a default is ever seen twice.
const LAYOUT = "blit.layout.v2";

function useLayout() {
	const [layout, setLayout] = useStored<Layout>(LAYOUT, { rail: 244, conversation: null, noRail: false });
	const live = useRef(layout);
	live.current = layout;
	const [, tick] = useState(0);
	const conversationWidth = useCallback((at: Layout) => {
		if (at.conversation !== null) return at.conversation;
		const rail = at.noRail ? 0 : at.rail;
		return Math.max(300, Math.round((window.innerWidth - rail) / 2));
	}, []);
	useEffect(() => {
		const root = document.documentElement;
		root.style.setProperty("--rail", `${layout.rail}px`);
		root.style.setProperty("--conversation", `${conversationWidth(layout)}px`);
		document.body.classList.toggle("no-rail", layout.noRail);
	}, [layout, conversationWidth]);
	useEffect(() => {
		const onResize = () => {
			if (live.current.conversation === null) tick((n) => n + 1);
		};
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);
	/** A grip's drag: the width follows the pointer, and is remembered when it lets go. */
	const drag =
		(key: "rail" | "conversation", min: number, max: number) => (event: React.PointerEvent<HTMLDivElement>) => {
			event.preventDefault();
			const grip = event.currentTarget;
			const startX = event.clientX;
			const startWidth = key === "conversation" ? conversationWidth(live.current) : live.current.rail;
			grip.classList.add("dragging");
			const move = (moved: PointerEvent) => {
				const width = Math.max(min, Math.min(max, startWidth + moved.clientX - startX));
				document.documentElement.style.setProperty(key === "rail" ? "--rail" : "--conversation", `${width}px`);
				live.current = { ...live.current, [key]: width };
			};
			const up = () => {
				grip.classList.remove("dragging");
				window.removeEventListener("pointermove", move);
				window.removeEventListener("pointerup", up);
				setLayout(live.current);
			};
			window.addEventListener("pointermove", move);
			window.addEventListener("pointerup", up);
		};
	return { layout, toggleRail: () => setLayout({ ...layout, noRail: !layout.noRail }), drag };
}

/** Whether a key press belongs to something a person is typing into. */
function typing(target: EventTarget | null): boolean {
	return (
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		(target instanceof HTMLElement && target.isContentEditable)
	);
}

/**
 * A window on the person's screen: the app's panel, in the same card as the
 * agent's screen draws, with the person's hands in it. It folds from its
 * header the way a card on the agent's screen does, because two cards that
 * look alike and answer a click differently is a page with two rules.
 */
function HandCard({ win, host, frozen }: { win: BlitWindow; host: Host; frozen: boolean }) {
	const [shut, setShut] = useState(false);
	const shelf = useShelf();
	const view = viewFor(win.app, win.data);
	if (!view?.Panel) return null;
	const label = appLabel(shelf, win.app);
	return (
		<article
			className={`win hand${view.fills ? " fills" : ""}${shut ? " shut" : ""}`}
			id={`hand-${win.id}`}
			style={{ "--app": `var(--${win.app}, var(--ink3))` } as React.CSSProperties}
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: folding a card is a mouse convenience */}
			<header title="Click to fold" onClick={() => setShut((was) => !was)}>
				<span className="app">{label}</span>
				{win.title === label ? null : <span className="title">{win.title}</span>}
				<span className="holding">{win.title === win.status ? "" : win.status}</span>
			</header>
			<div className="body">
				<view.Panel
					win={win}
					data={win.data}
					frozen={frozen}
					host={host}
					act={async (name, args) => {
						await window.blit.act(name, args ?? {});
					}}
				/>
			</div>
		</article>
	);
}

export function App() {
	const state = useBlitState();
	const shelf = useShelf();
	const chats = useChats();
	const { layout, toggleRail, drag } = useLayout();
	const keys = useKeys();

	// Which step is being looked at, and the frame that is — `viewing` alone
	// means the inspect is still in flight. `pick` numbers the requests, so a
	// slow answer to an old click is dropped.
	const [viewing, setViewing] = useState<number | null>(null);
	const [replay, setReplay] = useState<BlitInspect | null>(null);
	const [inspecting, setInspecting] = useState<BlitInspect | null>(null);
	const pick = useRef(0);
	const [doc, setDoc] = useState<BlitDoc | null>(null);
	const [error, setError] = useState("");
	const [sheet, setSheet] = useState<Target | null>(null);
	const [prefer, setPrefer] = useState<{ provider: string; model: string | null } | null>(null);
	const [settings, setSettings] = useState<SettingsRequest | null>(null);

	// A different chat is a different everything: nothing looked at carries over.
	const key = state?.key ?? null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chat changes, and only then
	useEffect(() => {
		pick.current += 1;
		setViewing(null);
		setReplay(null);
		setInspecting(null);
		setDoc(null);
	}, [key]);
	// A document the agent's commands produced (`/screen`, `/journal`, `/help`).
	const stateDoc = state?.doc ?? null;
	useEffect(() => {
		if (stateDoc) setDoc(stateDoc);
	}, [stateDoc]);
	useEffect(() => {
		document.body.classList.toggle("empty", !state);
		document.body.classList.toggle("scrubbing", viewing != null);
	}, [state, viewing]);
	// The rail's rows carry a step count and a busy dot, so it is asked again
	// whenever either moves.
	const step = state?.session.step;
	const busy = state?.busy;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `busy` is the trigger, not an input
	useEffect(() => {
		if (step === undefined) return;
		void refreshChats();
	}, [step, busy]);

	const open = useCallback(async (what: BlitOpenRequest) => {
		setError("");
		const result = await window.blit.open(what);
		if (!result.ok) setError(result.error);
	}, []);

	const selectFrame = useCallback(async (step: number | null) => {
		const mine = ++pick.current;
		setViewing(step);
		if (step == null) setReplay(null);
		const view = await window.blit.inspect(step);
		if (mine !== pick.current) return;
		if (step == null) {
			setInspecting((was) => (was && view ? view : was));
			return;
		}
		if (!view || view.live) return;
		setReplay(view);
		setInspecting((was) => (was ? view : was));
	}, []);
	const openInspect = useCallback(async () => {
		const mine = pick.current;
		const view = await window.blit.inspect(viewing);
		if (mine !== pick.current || !view) return;
		setInspecting(view);
	}, [viewing]);

	const send = useCallback((text: string) => {
		pick.current += 1;
		setViewing(null);
		setReplay(null);
		void window.blit.send(text);
	}, []);

	// The menu bar: its items are the page's, and it only says which was chosen.
	useCommand(
		useCallback(
			(command: string) => {
				if (command === "settings") setSettings((was) => (was ? null : { section: "providers" }));
				else if (command === "toggle-rail") toggleRail();
				else if (command === "inspect") void openInspect();
			},
			[toggleRail, openInspect],
		),
	);
	// Esc closes what is up — or stops the agent, as it does in the terminal front
	// end. ← and → walk the steps, when nothing that takes typing has the focus.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (settings || sheet) return; // the dialogs take the keyboard
			if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !typing(event.target)) {
				const list = state?.steps ?? replay?.steps ?? [];
				if (!list.length) return;
				event.preventDefault();
				// `null` is "now", one past the last step.
				const at = viewing == null ? list.length : list.indexOf(viewing);
				const next = event.key === "ArrowLeft" ? Math.max(0, at - 1) : Math.min(list.length, at + 1);
				const step = next >= list.length ? null : (list[next] ?? null);
				if (step !== viewing) void selectFrame(step);
				return;
			}
			if (event.key !== "Escape") return;
			if (settings || sheet) return; // the dialogs close themselves
			if (inspecting) return setInspecting(null);
			if (doc) return setDoc(null);
			if (state?.busy) void window.blit.interrupt();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [settings, sheet, inspecting, doc, state, replay, viewing, selectFrame]);

	const frame = viewing != null && replay?.windows ? replay : null;
	const windows = frame?.windows ?? state?.windows ?? [];
	const shown = frame?.screenView ?? state?.screen ?? { budget: 0, used: 0 };
	// The app the person talks through: the one the catalog says every chat has.
	const conversation = shelf?.apps.find((app) => app.required)?.id;
	const liveTurns = turnsOf(state?.windows, conversation) ?? [];
	const opening = liveTurns.find((turn) => turn.who === "user");
	const steps = state?.steps ?? replay?.steps ?? [];
	const active = state ? state.key : null;
	/** What the runtime lends the panels: speaking, the busy line, its asides, the way out to a browser. */
	const host: Host = {
		say: send,
		busy: state?.busy ? saying(state.busy, conversation) : null,
		notes: (state?.feed ?? [])
			.filter((item): item is Extract<BlitFeedItem, { kind: "note" }> => item.kind === "note")
			.map((item) => ({ id: item.id, text: item.note, after: item.after })),
		interrupt: () => void window.blit.interrupt(),
		openExternal: (url) => void window.blit.openExternal(url),
	};

	/** Leave the sheet for the settings, and come back to it afterwards. */
	const sheetToSettings = (focus?: string) => {
		const was = sheet;
		setSheet(null);
		setSettings({
			section: "providers",
			focus,
			back: (saved) => {
				setPrefer(saved);
				setSheet(was);
			},
		});
	};

	return (
		<>
			<div className="frame">
				<Rail
					active={active}
					onOpen={(workdir, session) => void open({ workdir, session })}
					onNew={(workdir) => {
						setPrefer(null);
						setSheet({ workdir });
					}}
					onPickFolder={async () => {
						// A folder with a chat in it opens that chat; one without gets the
						// sheet, the same way ＋ does — the first chat in a project is not a
						// different kind of chat from the second.
						const picked = await window.blit.pickFolder();
						if (!picked) return;
						if (picked.sessions[0]) await open({ workdir: picked.workdir, session: picked.sessions[0].id });
						else {
							setPrefer(null);
							setSheet({ workdir: picked.workdir });
						}
					}}
					onSettings={() => setSettings({ section: "providers" })}
				/>
				<div className="main">
					<Toolbar
						title={state ? (opening?.text ?? "New chat").replace(/\s+/g, " ").slice(0, 60) : "blit"}
						subtitle={state?.session.id}
						noRail={layout.noRail}
						onToggleRail={toggleRail}
						onInspect={() => void openInspect()}
					/>
					<main className="stage">
						{state ? (
							<>
								{/* Two screens on one world, and one kind of card on both. The person's:
								    the windows of the apps that give them a hand in it, the conversation
								    among them. The agent's: what the model is looking at, drawn to read. */}
								<section className="human">
									<div className="screen-head">Your screen</div>
									{/* The same cards as on the agent's screen, with the person's hands
									    on them. The conversation's card takes what the others leave, so
									    the box you type into stays at the bottom edge, where a chat keeps it. */}
									<div className="screen mine">
										{[...windows]
											.sort(
												(a, b) =>
													Number(Boolean(viewFor(a.app, a.data)?.fills)) -
													Number(Boolean(viewFor(b.app, b.data)?.fills)),
											)
											.map((win) => (
												<HandCard key={win.id} win={win} host={host} frozen={viewing != null} />
											))}
									</div>
								</section>
								<section className="agent">
									<div className="screen-head">
										The agent's screen <span className="dim">{viewing != null ? `· step ${viewing}` : "· now"}</span>
									</div>
									<FrameStrip steps={steps} selected={viewing} onSelect={(step) => void selectFrame(step)} />
									<Meter
										windows={windows}
										screen={shown}
										onPick={(id) =>
											document.getElementById(`win-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })
										}
									/>
									<Screen windows={windows} step={viewing ?? state.session.step} />
								</section>
								<div
									className="grip"
									id="grip-chat"
									title="Drag to resize"
									onPointerDown={drag("conversation", 300, 1200)}
								/>
							</>
						) : (
							<div className="nothing">
								<div>
									<h1>blit</h1>
									<p>An agent whose context is a screen of windows. This is that screen.</p>
									<p className="dim">Pick a chat on the left, or open a folder to start one.</p>
									{!chats || chats.keyed ? null : (
										<p className="no-keys">
											Nothing can answer yet.{" "}
											<Button kind="ghost" onClick={() => setSettings({ section: "providers" })}>
												Add an API key…
											</Button>
										</p>
									)}
									{error ? <p className="error">{error}</p> : null}
								</div>
							</div>
						)}
					</main>
				</div>
				{state ? (
					<Status
						session={state.session}
						shown={shown}
						viewing={viewing}
						spending={state.spending}
						onConfigure={() => {
							setPrefer(null);
							setSheet({ session: state.session });
						}}
					/>
				) : (
					<footer className="status" />
				)}
				<div className="grip rail-grip" id="grip-rail" title="Drag to resize" onPointerDown={drag("rail", 168, 420)} />
			</div>

			{inspecting ? (
				<Doc
					title={inspectTitle(inspecting)}
					content={inspectRoles(inspecting)}
					steps={steps}
					selected={viewing}
					onSelect={(step) => void selectFrame(step)}
					onClose={() => setInspecting(null)}
				/>
			) : doc ? (
				<Doc title={doc.title} content={doc.body} onClose={() => setDoc(null)} />
			) : null}

			<ChatSheet
				target={sheet}
				prefer={prefer}
				onClose={() => setSheet(null)}
				onStart={(workdir, choice) => {
					setSheet(null);
					void open({ workdir, choice });
				}}
				onSettings={sheetToSettings}
			/>
			<Settings
				request={settings}
				keys={keys}
				onClose={() => {
					const back = settings?.back;
					setSettings(null);
					back?.(keys.takeSaved());
				}}
			/>
		</>
	);
}
