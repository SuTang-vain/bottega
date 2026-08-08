/** The human side: a plain terminal conversation.
 *
 * Everything this experiment is about — windows, token budgets, paint order,
 * steps — is machinery, and a person testing the agent should not have to see
 * any of it. From out here it is a chat: you type, the agent goes away and does
 * something, and it answers.
 *
 * Underneath, one typed line is a message posted into the agent's `chat` window
 * and then a run of steps until it yields. That is the only coupling: the
 * conversation is the interface, the workspace is the implementation.
 */

import { Markdown, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { onSay } from "./apps/chat.ts";
import { step } from "./loop.ts";
import { renderWorkspace } from "./render.ts";
import { push, type Workspace } from "./workspace.ts";

const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RESET = "\x1b[0m";
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** A spinner that says the agent is working without saying what it is doing. */
function spinner(): { stop: () => void } {
	if (!stdout.isTTY) return { stop: () => {} };
	let i = 0;
	const timer = setInterval(() => {
		stdout.write(`\r${DIM}${FRAMES[i++ % FRAMES.length]} working${RESET} `);
	}, 90);
	return {
		stop: () => {
			clearInterval(timer);
			stdout.write("\r\x1b[2K");
		},
	};
}

const ansi = (code: string) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;

/**
 * Agent replies are prose with code in them, so they are rendered as markdown.
 *
 * pi-tui owns both halves of this: the markdown renderer, and — less obviously
 * but more importantly — terminal width. Measuring a line with `String.length`
 * mis-wraps every double-width character, which is most of the text if the
 * person testing the agent writes Chinese.
 */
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

function columns(): number {
	return Math.min(88, Math.max(40, (stdout.columns ?? 80) - 2));
}

function reply(text: string): string {
	return new Markdown(text, 2, 0, THEME).render(columns()).join("\n");
}

/** Plain wrapped text, for the harness's own asides. */
function aside(text: string): string {
	return wrapTextWithAnsi(text, columns())
		.map((line) => `  ${line}`)
		.join("\n");
}

export interface ChatOptions {
	/** Steps the agent may take per message before it has to come back. */
	maxSteps: number;
	/** Print the underlying step reports as well. */
	verbose: boolean;
}

export async function converse(ws: Workspace, options: ChatOptions): Promise<void> {
	const chatWindow = ws.windows.find((win) => win.app === "chat");
	if (!chatWindow) throw new Error("this workspace has no chat window — create it with `chat` in --apps");

	let replied = false;
	onSay((message) => {
		replied = true;
		stdout.write(`\r\x1b[2K\n${reply(message)}\n\n`);
	});

	// `output` is what makes readline echo. Without it the prompt can still be
	// drawn by hand and everything looks fine — until a person actually types
	// into a real terminal and sees nothing appear.
	const rl = createInterface({
		input: stdin,
		output: stdout,
		terminal: stdout.isTTY,
		prompt: `${BOLD}› ${RESET}`,
	});
	console.log(`${DIM}talking to ${ws.data.config.model ?? ws.data.config.provider} · working in ${ws.data.config.workdir}`);
	console.log(`type a message, or /exit${RESET}\n`);

	// Queue lines rather than awaiting `question()`: a piped script delivers every
	// line at once and then closes, and `question()` throws on the second one.
	const pending: string[] = [];
	let waiting: ((line: string | null) => void) | undefined;
	let closed = false;
	rl.on("line", (line) => {
		if (waiting) {
			const resolve = waiting;
			waiting = undefined;
			resolve(line);
		} else pending.push(line);
	});
	rl.on("close", () => {
		closed = true;
		waiting?.(null);
		waiting = undefined;
	});
	const nextLine = (): Promise<string | null> => {
		const queued = pending.shift();
		if (queued !== undefined) return Promise.resolve(queued);
		if (closed) return Promise.resolve(null);
		return new Promise((resolve) => {
			waiting = resolve;
		});
	};

	for (;;) {
		rl.prompt();
		const raw = await nextLine();
		if (raw === null) break;
		const line = raw.trim();
		if (!line) continue;
		if (line === "/exit" || line === "/quit") break;
		// Deliberately undocumented in the banner: the raw context, for when the
		// point of the session is the harness rather than the agent.
		if (line === "/screen") {
			console.log(`${DIM}${renderWorkspace(ws)}${RESET}`);
			continue;
		}

		rl.pause();
		push(chatWindow, `user: ${line}`);
		chatWindow.scroll = 0;
		ws.data.finished = false;
		ws.save();

		replied = false;
		const spin = spinner();
		let taken = 0;
		try {
			for (; taken < options.maxSteps; taken += 1) {
				const report = await step(ws);
				if (options.verbose) {
					spin.stop();
					for (const action of report.actions) console.log(`${DIM}  · ${action.name} → ${action.note}${RESET}`);
				}
				if (report.finished || report.idle) break;
			}
		} catch (error) {
			spin.stop();
			console.log(`${DIM}${aside(`(the agent hit an error: ${error instanceof Error ? error.message : String(error)})`)}${RESET}\n`);
			continue;
		}
		spin.stop();
		rl.resume();

		// Both of these are the agent's fault, not the user's, so say so plainly
		// rather than leaving the prompt to come back in silence.
		if (!replied && taken >= options.maxSteps) {
			console.log(`${DIM}${aside(`(still working after ${options.maxSteps} steps and hasn't said anything — ask it again to continue)`)}${RESET}\n`);
		} else if (!replied) {
			console.log(`${DIM}${aside("(the agent stopped without saying anything)")}${RESET}\n`);
		}
	}
	rl.close();
}
