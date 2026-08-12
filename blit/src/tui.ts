/** The human side, as a terminal application rather than a printout.
 *
 * The older front end was `readline` and `console.log`, which is fine until the
 * agent is doing something: the prompt has to be paused to stop it fighting the
 * spinner, and a paused prompt means you cannot say "no, not that file" until
 * after the file has been changed. Steering is most of what a person does with a
 * coding agent, so the input has to stay live while it works.
 *
 * pi-tui's main-screen mode is what makes that cheap. Output scrolls in the
 * terminal's own scrollback the way any command's does — you can select it, your
 * terminal search finds it, and nothing is redrawn behind your back — while one
 * pinned region at the bottom holds the editor. That is the shape of every
 * coding agent people already use, and it is not an accident: the transcript is
 * history and the input is now, and they should not move relative to each other.
 *
 * What appears here is only ever what the agent *said* — `chat_send` and nothing
 * else — plus, dimmed, what it did. Its text and its reasoning have no window,
 * so from out here they did not happen.
 */

import {
	Box,
	CombinedAutocompleteProvider,
	Container,
	Editor,
	ScrollView,
	SelectList,
	Markdown,
	ProcessTerminal,
	Spacer,
	KeybindingsManager,
	isKeyRelease,
	TUI_KEYBINDINGS,
	Text,
	TuiAltScreen,
	TuiMainScreen,
	matchesKey,
	setKeybindings,
	truncateToWidth,
	visibleWidth,
	type EditorTheme,
	type SelectListTheme,
} from "@earendil-works/pi-tui";
import { conversation, userSays } from "./apps/chat.ts";
import { activity } from "./apps/journal.ts";
import { newSession } from "./actions.ts";
import { step } from "./loop.ts";
import { renderWorkspace } from "./render.ts";
import { Workspace, type WindowState } from "./workspace.ts";

const ansi = (code: string) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
const DIM = ansi("2");
const BOLD = ansi("1");
const CYAN = ansi("36");
const YELLOW = ansi("33");

const THEME = {
	heading: ansi("1"),
	link: ansi("4;36"),
	linkUrl: ansi("2;36"),
	code: ansi("33"),
	codeBlock: ansi("33"),
	codeBlockBorder: ansi("2"),
	quote: ansi("2"),
	quoteBorder: ansi("2"),
	hr: ansi("2"),
	listBullet: ansi("36"),
	bold: ansi("1"),
	italic: ansi("3"),
	strikethrough: ansi("9"),
	underline: ansi("4"),
};

const SELECT_THEME: SelectListTheme = {
	selectedPrefix: ansi("36"),
	selectedText: ansi("1;36"),
	description: DIM,
	scrollInfo: DIM,
	noMatch: DIM,
};

const EDITOR_THEME: EditorTheme = { borderColor: DIM, selectList: SELECT_THEME };

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/**
 * The front end's own verbs, offered as you type `/`.
 *
 * These never reach the agent — they are the person's controls over what they
 * are looking at, which is why they are listed here and not among the tools.
 */
const COMMANDS = [
	{ name: "screen", description: "the exact context the agent sees this turn" },
	{ name: "journal", description: "everything it has done, in full" },
	{ name: "new", description: "start a fresh session here (this one stays in `blit list`)" },
	{ name: "delete", description: "delete this session and leave" },
	{ name: "help", description: "keys and commands" },
	{ name: "exit", description: "leave (the workspace is kept)" },
];

// The library's registry is an interface so that a downstream package can add
// its own bindings to it by declaration merging. pi does exactly this; so does
// this, with the same three names, so a `matches` call type-checks against them.
declare module "@earendil-works/pi-tui" {
	interface Keybindings {
		"app.interrupt": true;
		"app.clear": true;
		"app.exit": true;
	}
}

/**
 * The application's keys, spelled the way pi spells them.
 *
 * Its definitions rather than ones invented here, and its manager rather than a
 * comparison written by hand: the keys a person expects are the keys of the tool
 * they used last, and pi is the reference implementation for this library. It is
 * also what makes them configurable, since the manager is where a user's own
 * bindings would be read in.
 */
const KEYBINDINGS = {
	...TUI_KEYBINDINGS,
	"app.interrupt": { defaultKeys: "escape" as const, description: "Cancel or abort" },
	"app.clear": { defaultKeys: "ctrl+c" as const, description: "Clear editor" },
	"app.exit": { defaultKeys: "ctrl+d" as const, description: "Exit when editor is empty" },
};

/** The keys worth listing in `/help`, which the completion list cannot offer. */
const KEYS = [
	["esc", "cancel or abort"],
	["ctrl-c", "clear the editor, or exit when it is empty"],
	["ctrl-d", "exit when the editor is empty"],
];

/**
 * How much of a resumed conversation to put back on the screen.
 *
 * Enough to remember where you were, not the whole session — a hundred replayed
 * messages is a wall to scroll past before you can type, and the part worth
 * seeing is always the end.
 */
const REPLAYED = 8;

/** Terminals use these to mark where one prompt's output begins and ends. */
const ZONE_START = "\x1b]133;A\x07";
const ZONE_END = "\x1b]133;B\x07\x1b]133;C\x07";

/**
 * What the person said, marked down its whole left edge.
 *
 * A background colour was the first try, and it was nearly invisible: a subtle
 * one disappears into whatever the terminal's own background is, and a strong
 * one has to be chosen for a theme nobody told us about. A coloured bar owns a
 * column instead of a surface, so it reads the same on light and dark, and a
 * message of five lines is visibly one thing rather than five.
 *
 * The zone codes are pi's reason for making a message a region at all: a
 * terminal that understands them can jump between messages.
 */
class UserMessage extends Text {
	constructor(text: string, local = false) {
		// A slash command is you speaking too, so it keeps the bar — but it never
		// left this side, and colour is how that gets said. Giving it a different
		// shape would file it with the agent's output; giving it no mark at all
		// would leave the transcript looking like the agent ignored you.
		const paint = local ? DIM : (line: string) => BOLD(CYAN(line));
		const bar = local ? DIM("▌") : CYAN("▌");
		super(
			text
				.split("\n")
				.map((line) => `${bar} ${paint(line)}`)
				.join("\n"),
			1,
			0,
		);
	}

	override render(width: number): string[] {
		const lines = super.render(width);
		if (!lines.length) return lines;
		lines[0] = ZONE_START + lines[0];
		lines[lines.length - 1] = (lines[lines.length - 1] as string) + ZONE_END;
		return lines;
	}
}

/**
 * Pick a session from a list, with the arrow keys.
 *
 * Printing them and asking somebody to type an id back is what a tool does when
 * it has no screen. This one has a screen. It is also the only place the choice
 * is ever made — sessions here do not die of a full context, so a project tends
 * to have one and this list is short, which is exactly when a picker beats a
 * printout and an id.
 */
export async function pickSession(
	sessions: { id: string; root: string; at: number }[],
	preview: (id: string) => string,
): Promise<string | undefined> {
	const tui = new TuiMainScreen(new ProcessTerminal());
	const items = sessions.map((session) => ({
		value: session.id,
		label: session.id,
		description: `${new Date(session.at).toLocaleString()}  ${preview(session.id)}`.trim(),
	}));
	const list = new SelectList(items, 12, SELECT_THEME);
	tui.addChild(new Text(DIM("  pick a session · ↑↓ or j/k · enter · esc to cancel\n"), 0, 0));
	tui.addChild(list);
	tui.setFocus(list);
	tui.start();
	const chosen = await new Promise<string | undefined>((done) => {
		list.onSelect = (item) => done(item.value);
		const stop = tui.addInputListener((data: string) => {
			if (isKeyRelease(data)) return undefined;
			if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || matchesKey(data, "q")) {
				stop();
				done(undefined);
				return { consume: true };
			}
			return undefined;
		});
	});
	tui.stop();
	tui.clear();
	return chosen;
}

export interface TuiOptions {
	/** Steps the agent may take per message before it has to come back. */
	maxSteps: number;
	/** Show what the agent did, action by action. */
	verbose: boolean;
	/** A first message, so `blit "fix the build"` reads the way it looks. */
	opening?: string;
	/** Whether this session was resumed, so its conversation is put back. */
	resumed?: boolean;
}

/**
 * One line of status under the editor: what the agent is doing, or nothing.
 *
 * Deliberately one line. A person waiting on an agent wants to know that it is
 * alive and roughly where it is, and anything more than that competes with the
 * transcript for the same eyes.
 */
class Status extends Text {
	private frame = 0;
	private label = "";
	private timer: ReturnType<typeof setInterval> | undefined;
	/** When the person last touched the keyboard. */
	private typedAt = 0;

	private readonly redraw: () => void;

	constructor(redraw: () => void) {
		super("", 2, 0);
		this.redraw = redraw;
	}

	/**
	 * Called on every keystroke, so the animation can get out of the way.
	 *
	 * A spinner is a redraw on a timer, and a redraw while someone is typing is a
	 * cursor that jumps: the frame was 90ms, which is fast enough to look like
	 * flicker on the line you are working in. Nobody is watching an animation
	 * while they type, so it stands still until they stop.
	 */
	typing(): void {
		this.typedAt = Date.now();
	}

	working(label: string): void {
		this.label = label;
		if (!this.timer) {
			this.timer = setInterval(() => {
				if (Date.now() - this.typedAt < 500) return;
				this.frame += 1;
				this.paint();
				this.redraw();
			}, 200);
			// A spinner should not be a reason for the process to stay alive.
			this.timer.unref?.();
		}
		this.paint();
	}

	idle(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		this.setText("");
	}

	private paint(): void {
		const spin = FRAMES[this.frame % FRAMES.length];
		this.setText(DIM(`${spin} ${this.label}`));
	}
}

/**
 * The line along the bottom: where you are, and what this has cost.
 *
 * Every coding agent has one of these and most of them say the model and the
 * directory. This one also says the screen and the money, because that is what
 * this harness is *for*: the context is a fixed budget rendered every turn, and
 * a person testing it should be able to watch that number move without asking.
 * The reuse figure is the one worth the width — it is the difference between a
 * turn that costs cents and one that costs a fraction of one.
 */
function footerLine(ws: Workspace): string {
	const usage = ws.totalUsage();
	const budget = ws.data.viewport.budget;
	const spent = ws.onScreen().concat(ws.docked).reduce((sum, win) => sum + win.budget, 0);
	const where = ws.data.config.workdir.replace(process.env.HOME ?? "~", "~");
	const bits = [
		// Not the session's name. It is only ever needed to pass to `--resume`, and
		// that is a thing done before starting, not while typing — `blit list` has
		// it, and a footer read a hundred times a session should carry what changes.
		ws.data.config.model ?? ws.data.config.provider,
		where,
		`screen ~${Math.round(spent / 1000)}k/${Math.round(budget / 1000)}k`,
	];
	if (usage) {
		const read = usage.cacheRead;
		const prompt = usage.input + read + usage.cacheWrite;
		bits.push(`${ws.data.step} steps`, `cache ${prompt ? Math.round((100 * read) / prompt) : 0}%`, `$${usage.cost.total.toFixed(3)}`);
	}
	return DIM(bits.join("  ·  "));
}

/**
 * One tool call's arguments, for a person rather than for a parser.
 *
 * The stored form is the JSON that was sent, and half its width is punctuation:
 * `{"window":"w5","to":"74"}` says `w5` and `74`. Keys that the tool's own name
 * already implies are dropped — `sh` takes a command, `read` takes a path — and
 * the rest keep theirs, because `to=74` means nothing without the `to`.
 */
function callArgs(raw: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw || "{}");
	} catch {
		return raw;
	}
	if (!parsed || typeof parsed !== "object") return raw;
	return Object.entries(parsed as Record<string, unknown>)
		.map(([key, value]) => {
			const text = typeof value === "string" ? value : JSON.stringify(value);
			const short = text.length > 72 ? `${text.slice(0, 72)}…` : text;
			return OBVIOUS.has(key) ? short : `${key}=${short}`;
		})
		.join("  ")
		.replace(/\n/g, " ⏎ ");
}

/** Argument names a tool's own name already tells you. */
const OBVIOUS = new Set(["command", "text", "path", "pattern", "target", "summary", "note"]);

/**
 * The agent's screen, with its structure picked out and nothing else changed.
 *
 * Drawing the windows as actual boxes was tried and put back: the question this
 * view answers is "what is it looking at", and the moment a frame is added the
 * answer is "something close to that". Colour is the most that can be done
 * without making it a different screen — title bars are where one window ends
 * and the next begins, and in one flat grey they are the hardest thing to find.
 */
function screenText(screen: string): string {
	return screen
		.split("\n")
		.map((line) => {
			if (line.startsWith("─── screen ·")) return DIM(line);
			if (line.startsWith("─── ")) return BOLD(CYAN(line));
			if (line.startsWith("WORKSPACE ·")) return DIM(line);
			if (line.startsWith("⋮ ") || line.startsWith("(windows above")) return DIM(line);
			if (line.startsWith("!") || line.startsWith("[error]")) return YELLOW(line);
			return line;
		})
		.join("\n");
}

/**
 * The activity log, grouped by step.
 *
 * The grouping is the point. Everything in one step was issued at once and could
 * not inform anything else in it — that is the rule the agent is told and the
 * one a person is trying to check when they open this — and a flat list of calls
 * hides exactly that, since `s29.1` and `s29.2` differ by one character.
 */
function journalText(entries: { id: string; step: number; tool: string; args: string; note: string }[]): string {
	if (!entries.length) return "(nothing done yet)";
	const out: string[] = [];
	let step = -1;
	for (const entry of entries) {
		if (entry.step !== step) {
			step = entry.step;
			out.push(`${out.length ? "\n" : ""}${DIM(`── step ${step} ${"─".repeat(48)}`)}`);
		}
		// `think` carries its whole content in the note and nothing in its
		// arguments, so printing the two on separate lines left the tool sitting
		// alone above a blank. Anything with no arguments takes its first line of
		// note up beside its name.
		const shown = callArgs(entry.args);
		const note = entry.note.split("\n");
		const head = shown || (note.shift() ?? "");
		out.push(`  ${CYAN(entry.tool.padEnd(13))} ${head}`);
		for (const line of note) out.push(DIM(`  ${" ".repeat(13)} ${line}`));
	}
	return out.join("\n");
}

/**
 * Show something long on its own screen, and give the screen back on escape.
 *
 * The transcript is a conversation and should stay one. A four-hundred-line
 * render of the agent's context dumped into it is not something anybody wants
 * to scroll past for the rest of the session — it is a thing you *look at*, and
 * a thing you look at goes somewhere you can leave.
 *
 * The terminal's alternate screen is exactly that place: nothing written there
 * touches the scrollback, so leaving restores what was underneath. The dance is
 * pi's own: capture the main screen's render state, stop it while preserving
 * what it drew, hand the terminal to a second TUI, and put it all back after.
 */
async function pager(tui: TuiMainScreen, title: string, body: string): Promise<void> {
	const children = [...tui.children];
	const focus = tui.getFocusedComponent();
	const state = tui.captureRenderState();
	tui.stop({ preserveScreen: true });
	tui.setFocus(null);
	tui.clear();

	const alt = new TuiAltScreen(tui.terminal);
	const view = new ScrollView(new Text(body, 1, 0));
	const head = new Text(DIM(`${title}  ·  j/k ↑↓ scroll  ·  ctrl-d/u half page  ·  g/G ends  ·  q or esc to close`), 1, 0);
	alt.addChild(head);
	alt.addChild(view);
	alt.setLayoutRoot(view);
	alt.start();
	await new Promise<void>((done) => {
		const stop = alt.addInputListener((data: string) => {
			if (isKeyRelease(data)) return undefined;
			const half = Math.max(1, Math.floor(alt.terminal.rows / 2));
			// Arrows for anyone, vim's keys for anyone who has ever used `less` —
			// which is what this is. Both, because a pager that answers only one of
			// them is a pager somebody has to think about.
			if (matchesKey(data, "escape") || matchesKey(data, "q") || matchesKey(data, "ctrl+c")) {
				stop();
				done();
				return { consume: true };
			}
			if (matchesKey(data, "down") || matchesKey(data, "j")) view.scrollBy(1);
			else if (matchesKey(data, "up") || matchesKey(data, "k")) view.scrollBy(-1);
			else if (matchesKey(data, "pageDown") || matchesKey(data, "space") || matchesKey(data, "ctrl+f")) {
				view.scrollBy(alt.terminal.rows - 2);
			} else if (matchesKey(data, "pageUp") || matchesKey(data, "ctrl+b")) view.scrollBy(-(alt.terminal.rows - 2));
			else if (matchesKey(data, "ctrl+d")) view.scrollBy(half);
			else if (matchesKey(data, "ctrl+u")) view.scrollBy(-half);
			else if (matchesKey(data, "home") || matchesKey(data, "g")) view.scrollToStart();
			else if (matchesKey(data, "end") || matchesKey(data, "shift+g")) view.scrollToEnd();
			else return undefined;
			alt.requestRender();
			return { consume: true };
		});
	});
	alt.stop();
	alt.setFocus(null);
	alt.clear();

	tui.restoreRenderState(state);
	for (const child of children) tui.addChild(child);
	tui.invalidate();
	tui.setFocus(focus);
	tui.start();
	tui.requestRender(true);
}

export async function runTui(session: Workspace, options: TuiOptions): Promise<void> {
	let ws = session;
	const findChat = (w: Workspace): WindowState => {
		const win = w.windows.find((window) => window.app === "chat");
		if (!win) throw new Error("this workspace has no chat window — create it with `chat` in --apps");
		return win;
	};
	let chatWindow = findChat(ws);

	const keys = new KeybindingsManager(KEYBINDINGS);
	setKeybindings(keys);
	const tui = new TuiMainScreen(new ProcessTerminal());
	const status = new Status(() => tui.requestRender());
	// The editor draws its rules with `"─".repeat(width)` — the full width it is
	// handed, not the width inside its own padding — so padding the text moves the
	// text and leaves the lines running edge to edge. Handing it a narrower width
	// moves both, which is what a margin means.
	// No padding inside: the box around it supplies the margin, and doing it twice
	// pushes the text a step further in than everything it lines up with.
	const editor = new Editor(tui, EDITOR_THEME, { paddingX: 0 });
	const editorBox = new Box(1, 0);
	editorBox.addChild(editor);
	// `/` offers the front end's commands and `@` offers paths under the working
	// directory, both selected with the arrow keys. pi-tui owns the whole
	// interaction, which is the point of building on the library its own CLI uses:
	// the list, the filtering, the keys and the redraw are already right.
	editor.setAutocompleteProvider(new CombinedAutocompleteProvider(COMMANDS, ws.data.config.workdir));

	// Regions in order, and the order is the whole point: what has happened, then
	// what is happening, then where you type. `addChild` appends, so the
	// transcript needs a container of its own — appending straight to the TUI puts
	// every new line *below* the editor, which is the one place it cannot go.
	//
	// The same shape pi's own CLI uses, which is the reference implementation for
	// this library: document, then status, then editor.
	const transcript = new Container();
	const footer = new Text("", 2, 0);
	const refreshFooter = () => footer.setText(footerLine(ws));
	tui.addChild(transcript);
	// A line of air between the last thing said and the box you type in. Without
	// it the editor's border sits directly under the reply and reads as part of
	// it, and there is nowhere for the eye to stop.
	tui.addChild(new Spacer(1));
	tui.addChild(status);
	tui.addChild(editorBox);
	tui.addChild(footer);
	refreshFooter();

	/** Write a block into the transcript, above the pinned editor. */
	const emit = (lines: string): void => {
		transcript.addChild(new Text(lines, 0, 0));
	};
	const width = () => Math.min(88, Math.max(40, (process.stdout.columns ?? 80) - 4));

	// What the person has already been shown, so `drain` can tell what is new.
	// The transcript is *derived* from the two windows rather than accumulated
	// beside them: a second copy of a conversation is a copy that can disagree
	// with it, and this one cannot, because there is nothing to disagree with.
	// What the person has been shown, by the id of the last of it. Counting would
	// do until the day something is removed or amended, and then it would quietly
	// show the wrong messages; an id says exactly where the person got to.
	let lastTurn = "";
	let shownEntries = 0;
	const journalWindow = (): WindowState | undefined => ws.windows.find((win) => win.app === "journal");

	/**
	 * Show what the conversation has gained, and put the rest on the status line.
	 *
	 * The transcript is the conversation and nothing else. Activity is not history
	 * — it is what is happening *now* — and letting it settle into the transcript
	 * both buries the messages and, when a reply arrives mid-step, cuts a
	 * multi-line answer in half. So it lives on one line above the editor, rewritten
	 * as it goes and gone when the agent speaks. `/journal` has all of it, in full,
	 * for when the question is what it did rather than what it is doing.
	 */
	const drain = (): void => {
		const turns = conversation(chatWindow);
		const from = lastTurn ? turns.findIndex((turn) => turn.id === lastTurn) + 1 : 0;
		for (const turn of turns.slice(from)) {
			transcript.addChild(new Spacer(1));
			if (turn.who === "user") transcript.addChild(new UserMessage(turn.text));
			else transcript.addChild(new Markdown(turn.text, 1, 0, THEME));
		}
		lastTurn = turns[turns.length - 1]?.id ?? lastTurn;
		const done = activity(journalWindow() ?? chatWindow);
		if (options.verbose) {
			for (const entry of done.slice(shownEntries)) {
				if (entry.tool === "chat_send") continue; // already in the conversation
				emit(DIM(`  ${CYAN("·")} ${entry.tool.padEnd(11)} ${entry.note.split("\n")[0]}`));
			}
		}
		shownEntries = done.length;
		tui.requestRender();
	};

	/** The one live line: what it is doing right now, in its own words. */
	const doing = (): string => {
		const done = activity(journalWindow() ?? chatWindow);
		const last = done[done.length - 1];
		if (!last) return `working · step ${ws.data.step + 1}`;
		const detail = last.args.length > 48 ? `${last.args.slice(0, 48)}…` : last.args;
		return `${last.tool}${detail ? ` ${detail}` : ""}`;
	};

	tui.setFocus(editor);
	tui.start();

	// Typed lines are queued rather than handled inline: one may arrive while the
	// agent is mid-step, and it belongs in the chat window at the next step
	// boundary rather than in the middle of applying an action.
	const queue: string[] = [];
	let wake: (() => void) | undefined;
	let running = false;
	let quit = false;

	editor.onSubmit = (text: string) => {
		const line = text.trim();
		editor.setText("");
		if (!line) return;
		// The editor keeps a history for the arrow keys, but only of what it is
		// told about — it cannot see a submission it did not handle itself.
		editor.addToHistory(line);
		ws.rememberInput(line);
		// The editor keeps a history for the arrow keys, but only of what it is
		// told about — it cannot see a submission it did not handle itself.
		editor.addToHistory(line);
		// Not echoed here: it is echoed when it reaches the chat window, which is
		// the only place a message exists. A slash command never gets there, so it
		// is echoed on the spot.
		if (line.startsWith("/") && !line.startsWith("//")) {
			transcript.addChild(new Spacer(1));
			transcript.addChild(new UserMessage(line, true));
		}
		queue.push(line);
		wake?.();
		tui.requestRender();
	};

	// The keys a terminal application is expected to answer, spelled the way pi
	// spells them — it is the reference implementation for this library and the
	// thing a person will have used most recently. Esc interrupts the work rather
	// than the process: an agent halfway through a wrong idea should be stoppable
	// without losing the session it is stopped in.
	// Cancels the model call that is in flight. An interrupt that waits for the
	// current turn to finish is not an interrupt — the whole reason to press esc
	// is that the thing you want stopped is happening now.
	let stopping: AbortController | undefined;
	tui.addInputListener((data: string) => {
		// A key press and its release are two events under the Kitty protocol, and
		// the TUI only filters releases for the focused component — a listener sees
		// both. Acting on each meant one physical ctrl-c counted as two.
		if (isKeyRelease(data)) return undefined;
		// Through the library's matcher, not by comparing bytes. Ghostty, Kitty and
		// WezTerm speak the Kitty keyboard protocol, where ctrl-c arrives as a CSI-u
		// sequence rather than as \x03 — so a comparison against the raw byte works
		// in Terminal.app and silently does nothing in every terminal worth using.
		if (keys.matches(data, "app.interrupt")) {
			if (running) {
				stopping?.abort();
				emit(DIM("  (stopped)"));
				tui.requestRender();
				return { consume: true };
			}
			return undefined;
		}
		if (keys.matches(data, "app.clear")) {
			// Clears what you were typing, or leaves if there is nothing to clear.
			// There was a "press again to exit" step here and it was noise: the state
			// it needed was one more thing to get wrong, and it did — clearing counted
			// as the first press, so changing your mind twice ended the session.
			if (editor.getText().trim()) {
				editor.setText("");
				tui.requestRender();
				return { consume: true };
			}
			quit = true;
			wake?.();
			return { consume: true };
		}

		if (keys.matches(data, "app.exit")) {
			// Ctrl-D on an empty line is end of input, which here means goodbye.
			if (!editor.getText().length) {
				quit = true;
				wake?.();
				return { consume: true };
			}
			return undefined;
		}
		status.typing();
		return undefined;
	});

	/** Open something on the alternate screen, once at a time. */
	let paging = false;
	const show = async (title: string, body: string): Promise<void> => {
		if (paging) return;
		paging = true;
		try {
			await pager(tui, title, body);
		} finally {
			paging = false;
		}
	};

	const say = (text: string): void => {
		// Through the app, not around it. The person's half of the conversation
		// belongs in the same buffer the agent's half does.
		userSays(chatWindow, text, ws.data.step);
		ws.data.finished = false;
		ws.save();
		drain();
	};

	/**
	 * Slash commands are the front end's, and never reach the agent.
	 *
	 * A leading `//` is not one: it is how you say a line that begins with a
	 * slash and means it. Completion is why this matters — typing `/` twice makes
	 * the completer offer *paths*, since a leading slash is an absolute path, and
	 * accepting one used to leave a line that was neither a command nor anything
	 * the person had decided to send.
	 */
	const command = (line: string): boolean => {
		if (!line.startsWith("/") || line.startsWith("//")) return false;
		const [verb] = line.slice(1).split(/\s+/);
		if (verb === "exit" || verb === "quit") {
			quit = true;
			wake?.();
		} else if (verb === "screen") {
			void show("the screen the agent sees", screenText(renderWorkspace(ws)));
		} else if (verb === "delete") {
			// Deleting the session you are in has to end it too: what is on screen
			// stops existing, and staying would be talking to a directory that is
			// gone. Everything else about it is already saved, so nothing is lost
			// that was not chosen.
			const id = ws.name;
			Workspace.remove(id, ws.data.config.workdir);
			quit = true;
			wake?.();
			emit(DIM(`  (deleted ${id})`));
			tui.requestRender();
		} else if (verb === "new") {
			// Emptying the session in place was the old verb, and it destroyed
			// something to get a blank screen. A session costs a directory, so
			// starting another one is free and keeps the last one readable.
			void (async () => {
				const fresh = await newSession(ws);
				emit(DIM(`  (new session ${fresh.name} — the last one is in \`blit list\`)`));
				transcript.clear();
				lastTurn = "";
				shownEntries = 0;
				ws = fresh;
				chatWindow = findChat(ws);
				refreshFooter();
				tui.requestRender(true);
			})();
		} else if (verb === "journal") {
			void show("everything it has done", journalText(activity(journalWindow() ?? chatWindow)));
		} else if (verb === "help") {
			const width = Math.max(...COMMANDS.map((c) => c.name.length)) + 1;
			void show(
				"commands and keys",
				[
					...COMMANDS.map((c) => `/${c.name.padEnd(width)} ${c.description}`),
					"",
					...KEYS.map(([key, what]) => `${(key as string).padEnd(width + 1)} ${what}`),
				].join("\n"),
			);
		} else {
			emit(DIM(`  unknown command '${line}' — ${COMMANDS.map((c) => `/${c.name}`).join(", ")}`));
			tui.requestRender();
		}
		return true;
	};

	for (const line of ws.inputHistory()) editor.addToHistory(line);

	// Coming back to a session should look like coming back to it. The window the
	// agent reads still holds the whole conversation, so the person's side can be
	// rebuilt from the same place — the alternative is a blank screen that claims
	// to be a continuation, and an agent answering something the person cannot see.
	const history = options.resumed ? conversation(chatWindow) : [];
	if (history.length) {
		const recent = history.slice(-REPLAYED);
		if (recent.length < history.length) {
			emit(DIM(`  ⋯ ${history.length - recent.length} earlier message(s)`));
		}
		for (const turn of recent) {
			transcript.addChild(new Spacer(1));
			if (turn.who === "user") transcript.addChild(new UserMessage(turn.text));
			else transcript.addChild(new Markdown(turn.text, 1, 0, THEME));
		}
		lastTurn = history[history.length - 1]?.id ?? "";
		shownEntries = activity(journalWindow() ?? chatWindow).length;
		tui.requestRender();
	}

	if (options.opening) queue.push(options.opening);

	try {
		for (;;) {
			if (!queue.length) {
				if (quit) break;
				await new Promise<void>((resolve) => {
					wake = resolve;
				});
				wake = undefined;
				continue;
			}
			const line = queue.shift() as string;
			if (command(line)) continue;
			say(line);
			if (running) continue;

			running = true;
			// "Did it say anything" is a question about the conversation, so ask the
			// conversation rather than counting callbacks.
			const before = conversation(chatWindow).length;
			let taken = 0;
			try {
				for (; taken < options.maxSteps; taken += 1) {
					// Anything typed while the last step ran goes in before this one, so
					// a correction lands as early as it possibly can.
					for (const queued of queue.splice(0)) {
						if (!command(queued)) say(queued);
					}
					if (quit) break;
					status.working(doing());
					tui.requestRender();
					stopping = new AbortController();
					const report = await step(ws, stopping.signal);
					refreshFooter();
					drain();
					status.working(doing());
					if (report.finished || report.idle) break;
					if (stopping.signal.aborted) break;
				}
			} catch (error) {
				// A stop the person asked for is not an error to report back to them.
				if (!stopping?.signal.aborted) {
					emit(DIM(`  (the agent hit an error: ${error instanceof Error ? error.message : String(error)})`));
				}
			}
			status.idle();
			refreshFooter();
			running = false;
			// Both of these are the agent's doing, not the person's, so say them
			// rather than letting the prompt come back in silence.
			const spoke = conversation(chatWindow).length > before;
			if (quit) continue;
			if (!spoke && taken >= options.maxSteps) {
				emit(DIM(`  (still working after ${options.maxSteps} steps and hasn't said anything — ask it to continue)`));
			} else if (!spoke) {
				emit(DIM("  (the agent stopped without saying anything)"));
			}
			tui.requestRender();
		}
	} finally {
		status.idle();
		tui.stop();
	}
}
