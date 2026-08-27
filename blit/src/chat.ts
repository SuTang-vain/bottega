/** The human side without a terminal: lines in, lines out.
 *
 * `--plain` and every piped test run through here. It is the same session as the
 * TUI — same loop, same slash commands, both from `session.ts` — drawn with
 * `console.log` instead of a component tree, because a pipe has no cursor to
 * pin an editor to and a test should not have to drive one.
 *
 * What it does not have is a live input while the agent works. That is the whole
 * reason the TUI exists, and pretending otherwise here would be a worse version
 * of it rather than a smaller one.
 */

import { Markdown, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import type { Turn } from "./conversation.ts";
import { BOLD, CYAN, DIM, Session, type Doc, type Entry, type Presenter, type SessionOptions } from "./session.ts";
import type { Workspace } from "./workspace.ts";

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

/** Plain wrapped text, for the harness's own asides. */
function aside(text: string): string {
	return wrapTextWithAnsi(text, columns())
		.map((line) => `  ${line}`)
		.join("\n");
}

export type ChatOptions = SessionOptions;

export async function converse(ws: Workspace, options: ChatOptions): Promise<void> {
	// `output` is what makes readline echo. Without it the prompt can still be
	// drawn by hand and everything looks fine — until a person actually types
	// into a real terminal and sees nothing appear.
	const rl = createInterface({
		input: stdin,
		output: stdout,
		terminal: stdout.isTTY,
		prompt: `${BOLD("›")} `,
	});
	console.log(DIM(`${ws.name} · ${ws.data.config.model ?? ws.data.config.provider} · ${ws.data.config.workdir}`));
	console.log(DIM("type a message, or /help"));

	const view: Presenter = {
		turn(turn: Turn) {
			if (turn.who === "user") stdout.write(`${BOLD("›")} ${turn.text}\n`);
			else stdout.write(`\n${new Markdown(turn.text, 2, 0, THEME).render(columns()).join("\n")}\n`);
		},
		action(entry: Entry) {
			console.log(DIM(`  ${CYAN("·")} ${entry.tool.padEnd(11)} ${entry.note.split("\n")[0]}`));
		},
		note(text: string) {
			console.log(DIM(aside(text)));
		},
		// No alternate screen and nothing to restore: a pipe reads what it is given,
		// in the order it was given it.
		show(doc: Doc) {
			console.log(`\n${DIM(`── ${doc.title} ${"─".repeat(Math.max(0, columns() - doc.title.length - 4))}`)}\n${doc.body}\n`);
		},
	};

	const session = new Session(ws, view, options);
	const running = session.run();

	// Lines are handed straight over. A piped script delivers every line at once
	// and then closes, so they queue in the session rather than being awaited one
	// at a time — `question()` throws on the second of them.
	// Only where somebody is watching: a pipe delivers its lines all at once, and
	// prompting for each of them writes a row of `›` with nothing between them.
	const prompt = () => {
		if (stdout.isTTY && !session.busy) rl.prompt();
	};
	rl.on("line", (line: string) => {
		const text = line.trim();
		if (text) session.submit(text);
		prompt();
	});
	rl.on("close", () => session.leave());
	prompt();

	await running;
	rl.close();
}
