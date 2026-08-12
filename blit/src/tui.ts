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
 * What appears here is only ever what the agent *said* — `chat_say` and nothing
 * else — plus, dimmed, what it did. Its text and its reasoning have no window,
 * so from out here they did not happen.
 */

import {
	Container,
	Editor,
	Markdown,
	ProcessTerminal,
	Spacer,
	Text,
	TuiMainScreen,
	type EditorTheme,
	type SelectListTheme,
} from "@earendil-works/pi-tui";
import { conversation, userSays } from "./apps/chat.ts";
import { activity } from "./apps/journal.ts";
import { step } from "./loop.ts";
import { renderWorkspace } from "./render.ts";
import type { WindowState, Workspace } from "./workspace.ts";

const ansi = (code: string) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
const DIM = ansi("2");
const BOLD = ansi("1");
const CYAN = ansi("36");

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
	constructor(text: string) {
		super(
			text
				.split("\n")
				.map((line) => `${CYAN("▌")} ${BOLD(CYAN(line))}`)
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

export interface TuiOptions {
	/** Steps the agent may take per message before it has to come back. */
	maxSteps: number;
	/** Show what the agent did, action by action. */
	verbose: boolean;
	/** A first message, so `viewport "fix the build"` reads the way it looks. */
	opening?: string;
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

	private readonly redraw: () => void;

	constructor(redraw: () => void) {
		super("", 1, 0);
		this.redraw = redraw;
	}

	working(label: string): void {
		this.label = label;
		if (!this.timer) {
			this.timer = setInterval(() => {
				this.frame += 1;
				this.paint();
				this.redraw();
			}, 90);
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

export async function runTui(ws: Workspace, options: TuiOptions): Promise<void> {
	const chatWindow = ws.windows.find((win) => win.app === "chat");
	if (!chatWindow) throw new Error("this workspace has no chat window — create it with `chat` in --apps");

	const tui = new TuiMainScreen(new ProcessTerminal());
	const status = new Status(() => tui.requestRender());
	const editor = new Editor(tui, EDITOR_THEME, { paddingX: 1 });

	// Regions in order, and the order is the whole point: what has happened, then
	// what is happening, then where you type. `addChild` appends, so the
	// transcript needs a container of its own — appending straight to the TUI puts
	// every new line *below* the editor, which is the one place it cannot go.
	//
	// The same shape pi's own CLI uses, which is the reference implementation for
	// this library: document, then status, then editor.
	const transcript = new Container();
	const footer = new Text("", 1, 0);
	const refreshFooter = () => footer.setText(footerLine(ws));
	tui.addChild(transcript);
	tui.addChild(status);
	tui.addChild(editor);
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
				if (entry.tool === "chat_say") continue; // already in the conversation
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

	emit(DIM("esc interrupts · ctrl-c clears, twice exits · ctrl-d exits · /help\n"));
	tui.setFocus(editor);
	tui.start();

	// Typed lines are queued rather than handled inline: one may arrive while the
	// agent is mid-step, and it belongs in the chat window at the next step
	// boundary rather than in the middle of applying an action.
	const queue: string[] = [];
	let wake: (() => void) | undefined;
	let running = false;
	let quit = false;
	let clearArmed = false;

	editor.onSubmit = (text: string) => {
		const line = text.trim();
		editor.setText("");
		if (!line) return;
		// Not echoed here: it is echoed when it reaches the chat window, which is
		// the only place a message exists.
		if (line.startsWith("/")) emit(`${BOLD("›")} ${line}`);
		queue.push(line);
		wake?.();
		tui.requestRender();
	};

	// The keys a terminal application is expected to answer, spelled the way pi
	// spells them — it is the reference implementation for this library and the
	// thing a person will have used most recently. Esc interrupts the work rather
	// than the process: an agent halfway through a wrong idea should be stoppable
	// without losing the session it is stopped in.
	let interrupted = false;
	tui.addInputListener((data: string) => {
		if (data === "\x1b") {
			if (running) {
				interrupted = true;
				emit(DIM("  (interrupted — the agent will stop after this step)"));
				tui.requestRender();
				return { consume: true };
			}
			return undefined;
		}
		if (data === "\x03") {
			// Ctrl-C clears what you were typing; twice in a row means you meant it.
			if (editor.getText().trim()) {
				editor.setText("");
				clearArmed = true;
				tui.requestRender();
				return { consume: true };
			}
			if (clearArmed) {
				quit = true;
				wake?.();
				return { consume: true };
			}
			clearArmed = true;
			emit(DIM("  (ctrl-c again to exit)"));
			tui.requestRender();
			return { consume: true };
		}
		if (data === "\x04") {
			// Ctrl-D on an empty line is end of input, which here means goodbye.
			if (!editor.getText().length) {
				quit = true;
				wake?.();
				return { consume: true };
			}
			return undefined;
		}
		clearArmed = false;
		return undefined;
	});

	const say = (text: string): void => {
		// Through the app, not around it. The person's half of the conversation
		// belongs in the same buffer the agent's half does.
		userSays(chatWindow, text, ws.data.step);
		ws.data.finished = false;
		ws.save();
		drain();
	};

	/** Slash commands are the front end's, and never reach the agent. */
	const command = (line: string): boolean => {
		if (!line.startsWith("/")) return false;
		const [verb] = line.slice(1).split(/\s+/);
		if (verb === "exit" || verb === "quit") {
			quit = true;
			wake?.();
		} else if (verb === "screen") {
			emit(DIM(renderWorkspace(ws)));
		} else if (verb === "journal") {
			// The other face of the same window the agent reads — unelided, because
			// the eliding is there to fit a token budget this side does not have.
			const done = activity(journalWindow() ?? chatWindow);
			if (!done.length) emit(DIM("  (nothing done yet)"));
			for (const entry of done) {
				emit(DIM(`  ${entry.id.padEnd(7)} ${entry.tool}(${entry.args})`));
				if (entry.note) emit(DIM(`  ${" ".repeat(7)}   → ${entry.note.split("\n")[0]}`));
			}
		} else if (verb === "help") {
			emit(
				DIM(
					"  /screen   the exact context the agent sees this turn\n" +
						"  /journal  everything it has done, in full\n" +
						"  /exit    leave (the workspace is kept)\n" +
						"  esc      stop the agent after its current step\n" +
						"  ctrl-c   clear the input; again on an empty line to exit\n" +
						"  ctrl-d   exit",
				),
			);
		} else {
			emit(DIM(`  unknown command '${line}' — /screen, /exit`));
		}
		tui.requestRender();
		return true;
	};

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
					const report = await step(ws);
					refreshFooter();
					drain();
					status.working(doing());
					if (report.finished || report.idle) break;
					if (interrupted) {
						interrupted = false;
						break;
					}
				}
			} catch (error) {
				emit(DIM(`  (the agent hit an error: ${error instanceof Error ? error.message : String(error)})`));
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
