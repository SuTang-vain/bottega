/** A session with a person: lines in, steps run, whatever it said back out.
 *
 * The loop lives here and the front end is a presenter: it is handed what
 * happened and decides how it looks. Nothing in this file draws anything. The
 * desktop's main process is the presenter today; the shape is kept so that a
 * second one would be a second renderer of the same conversation, not a second
 * copy of it.
 */

import type { ToolCall } from "@earendil-works/pi-ai";
import { newSession, personActs } from "@umwelt/core/actions.ts";
import { getApp, type Turn } from "@umwelt/core/app.ts";
import { renderWorkspace } from "@umwelt/core/render.ts";
import { conversationApp, isSpeaking, personSays, transcript } from "@umwelt/core/roles.ts";
import { Workspace } from "@umwelt/core/workspace.ts";
import { step } from "./loop.ts";

/** One line of the journal, as the app records it. */
export interface Entry {
	id: string;
	step: number;
	tool: string;
	args: string;
	note: string;
}

/** An entry as the action it records, for asking the conversation whether it was speech. */
function asAction(entry: Entry): { name: string; arguments?: Record<string, unknown> } {
	try {
		return { name: entry.tool, arguments: JSON.parse(entry.args || "{}") };
	} catch {
		return { name: entry.tool };
	}
}

/**
 * Something long enough to want its own screen.
 *
 * `kind` rather than a rendered string, because how it is shown is the
 * presenter's business: the terminal application opens a pager on the alternate
 * screen, a pipe prints it and moves on.
 */
export interface Doc {
	kind: "screen" | "journal" | "help";
	title: string;
	body: string;
}

/**
 * What it is doing right now, for a front end to say in its own words.
 *
 * `text` is the sentence a terminal prints. The rest is the same fact as
 * structure, because a graphical front end wants to write "Running pytest -q"
 * and should not have to parse that back out of a status line.
 */
export interface Doing {
	text: string;
	/** The tool this step is on, once it has a name. Absent means: thinking. */
	action?: string;
	arguments?: Record<string, unknown>;
}

/** What a front end has to be able to do with what happens. */
export interface Presenter {
	/** Somebody said something — the person or the agent. */
	turn(turn: Turn): void;
	/** One action the agent took, when the front end is showing them. */
	action?(entry: Entry): void;
	/** The harness's own aside: an error, a stop, a note about a session. */
	note(text: string): void;
	/** Put a document in front of the person. */
	show(doc: Doc): void | Promise<void>;
	/** What it is doing right now, or null when it stops doing anything. */
	busy?(what: Doing | null): void;
	/** `/new` replaced the workspace: forget what was shown of the last one. */
	reset?(ws: Workspace): void;
	/** Extra lines for `/help` — the keys, which only a real terminal has. */
	keys?: [string, string][];
}

export interface SessionOptions {
	/** Steps the agent may take per message before it has to come back. */
	maxSteps: number;
	/** Show every action, not just what the agent said. */
	verbose?: boolean;
	/** This session was resumed, so its conversation is put back first. */
	resumed?: boolean;
	/** A first message, so `blit "fix the build"` reads the way it looks. */
	opening?: string;
}

/**
 * The front end's own verbs, which never reach the agent.
 *
 * A table rather than a switch, because it is read three ways: dispatched here,
 * offered by the editor's completion, and printed by `/help`. A command that
 * exists in only two of those is the bug this shape prevents.
 */
export const COMMANDS: { name: string; description: string; run(session: Session): void | Promise<void> }[] = [
	{
		name: "screen",
		description: "the exact context the agent sees this turn",
		run: (session) =>
			session.present({
				kind: "screen",
				title: "the screen the agent sees",
				body: renderWorkspace(session.ws),
			}),
	},
	{
		name: "journal",
		description: "everything it has done, in full",
		run: (session) =>
			session.present({ kind: "journal", title: "everything it has done", body: journalText(session.entries()) }),
	},
	{
		name: "new",
		description: "start a fresh session here (this one stays in `blit list`)",
		run: (session) => session.startFresh(),
	},
	{
		name: "delete",
		description: "delete this session and leave",
		run: (session) => session.deleteSelf(),
	},
	{
		name: "help",
		description: "keys and commands",
		run: (session) => session.present({ kind: "help", title: "commands and keys", body: session.helpText() }),
	},
	{ name: "exit", description: "leave (the workspace is kept)", run: (session) => session.leave() },
];

/**
 * How much of a resumed conversation to put back on the screen.
 *
 * Enough to remember where you were, not the whole session — a hundred replayed
 * messages is a wall to scroll past before you can type, and the part worth
 * seeing is always the end.
 */
export const REPLAYED = 8;

export class Session {
	ws: Workspace;
	private readonly view: Presenter;
	private readonly options: SessionOptions;
	/** Lines typed but not yet handed to the agent. */
	private readonly queue: string[] = [];
	/**
	 * What the person did to the world, waiting to be applied: between steps
	 * while the agent is working, at once when it is not. A change under a
	 * running step would be a screen that disagrees with the state it was drawn
	 * from.
	 */
	private readonly acts: ToolCall[] = [];
	private wake: (() => void) | undefined;
	private running = false;
	private quit = false;
	private stopping: AbortController | undefined;
	/** The last conversation turn the person has been shown, by id. */
	private lastTurn = "";
	private shownEntries = 0;

	constructor(ws: Workspace, view: Presenter, options: SessionOptions) {
		this.ws = ws;
		this.view = view;
		this.options = options;
		Session.attach(ws);
	}

	/**
	 * Take a workspace over, and record that somebody is talking to it.
	 *
	 * The flag is written into the workspace rather than held here because it
	 * changes the *screen*: a session with a person in it is one where the
	 * conversation changes at both ends of every turn, and a window like that is
	 * painted last. `blit render` on the saved session then shows what the agent
	 * actually saw, instead of what a batch run would have.
	 */
	private static attach(ws: Workspace): void {
		ws.data.interactive = true;
		// Saved now rather than at the first message: a session somebody opened and
		// then closed without typing is still a session with a person in it, and
		// `blit render` on it should show the screen that person would have seen.
		ws.save();
		if (!conversationApp(ws.data.config.apps))
			throw new Error("this workspace has no conversation — put an app that holds one in --apps, such as `chat`");
	}

	/** Everything the agent has done, as the journal projects it. */
	entries(): Entry[] {
		const journal = this.ws.windows.find((win) => win.app === "journal");
		if (!journal) return [];
		const shown = (getApp(journal.app).snapshot?.(journal, { from: 0, to: 0, total: 0, cost: 0 }) ?? {}) as {
			entries?: Entry[];
		};
		return shown.entries ?? [];
	}

	/** Whether the agent is mid-turn, which is what makes esc mean "stop". */
	get busy(): boolean {
		return this.running;
	}

	/** A line the person typed. Queued, because one may arrive mid-step. */
	submit(line: string): void {
		this.queue.push(line);
		this.wake?.();
	}

	/**
	 * The person acts on an app — marks a task done, closes a window. Applied at
	 * the next safe moment, and the agent is woken to look, the way a message
	 * wakes it: the world changed, and it should see.
	 */
	act(call: ToolCall): void {
		this.acts.push(call);
		this.wake?.();
	}

	/** Apply what the person did, and say so where they can see it. */
	private async perform(): Promise<boolean> {
		let any = false;
		for (const call of this.acts.splice(0)) {
			const result = await personActs(this.ws, call, { workdir: this.ws.data.config.workdir });
			this.ws.save();
			this.view.note(`(user · ${call.name} → ${result.note.replace(/^w\d+: /, "")})`);
			any = true;
		}
		if (any) this.drain();
		return any;
	}

	/** Stop the model call in flight. Waiting for the turn to end is not a stop. */
	interrupt(): boolean {
		if (!this.running) return false;
		this.stopping?.abort();
		return true;
	}

	/**
	 * Leaving. At least as forceful as stopping, which it was not.
	 *
	 * This used to set the flag and wake the idle wait — enough for a session
	 * sitting at the prompt, and nothing at all for one mid-request: `quit` is
	 * next read *after* `step()` returns, so leaving cost whatever was left of a
	 * model call. Measured at up to the ninety-second watchdog for a provider
	 * that had gone quiet, and "as long as the answer takes" for one that had
	 * not, while `interrupt` — the weaker verb — ended the same call at once.
	 *
	 * Abandoning the call is safe because a step writes the workspace once, after
	 * its actions: a call dropped here leaves nothing half-done. What is lost is
	 * a reply that nobody was going to read.
	 */
	leave(): void {
		this.quit = true;
		this.stopping?.abort();
		this.wake?.();
	}

	present(doc: Doc): void {
		void this.view.show(doc);
	}

	helpText(): string {
		const width = Math.max(...COMMANDS.map((command) => command.name.length)) + 1;
		const lines = COMMANDS.map((command) => `/${command.name.padEnd(width)} ${command.description}`);
		if (this.view.keys?.length) {
			lines.push("", ...this.view.keys.map(([key, what]) => `${key.padEnd(width + 1)} ${what}`));
		}
		return lines.join("\n");
	}

	/**
	 * Another session here, and this one stays where `blit list` can find it.
	 *
	 * Emptying the workspace in place was the old verb, and it had to destroy a
	 * conversation to produce a blank screen.
	 */
	async startFresh(): Promise<void> {
		const fresh = await newSession(this.ws);
		this.ws = fresh;
		Session.attach(fresh);
		this.lastTurn = "";
		this.shownEntries = 0;
		this.view.reset?.(fresh);
		this.view.note(`(new session ${fresh.name} — the last one is in \`blit list\`)`);
	}

	/**
	 * Delete the session you are in, which has to end it too: what is on screen
	 * stops existing, and staying would be talking to a directory that is gone.
	 */
	deleteSelf(): void {
		const id = this.ws.name;
		Workspace.remove(this.ws.store, id, this.ws.data.config.workdir);
		this.view.note(`(deleted ${id})`);
		this.leave();
	}

	/** Post a line into the chat window the agent reads. */
	private say(text: string): void {
		personSays(this.ws, text, this.ws.data.step);
		this.ws.save();
		this.drain();
	}

	/**
	 * A slash command, or false if the line is for the agent.
	 *
	 * A leading `//` is not a command: it is how you say a line that begins with a
	 * slash and means it.
	 */
	private async handle(line: string): Promise<boolean> {
		if (!line.startsWith("/") || line.startsWith("//")) return false;
		const [verb] = line.slice(1).split(/\s+/);
		const command =
			COMMANDS.find((entry) => entry.name === verb) ??
			(verb === "quit" ? COMMANDS.find((e) => e.name === "exit") : undefined);
		if (!command) {
			this.view.note(`unknown command '${line}' — ${COMMANDS.map((entry) => `/${entry.name}`).join(", ")}`);
			return true;
		}
		// Awaited, because `/new` replaces the workspace and the next line typed
		// belongs to whichever session it ends up in. Fired and forgotten, a `/new`
		// followed immediately by anything else raced it.
		await command.run(this);
		return true;
	}

	/**
	 * Show what the conversation has gained since the person last looked.
	 *
	 * Derived from the window rather than accumulated beside it: a second copy of
	 * a conversation is a copy that can disagree with it, and this one cannot,
	 * because there is nothing to disagree with.
	 */
	private drain(): void {
		const turns = transcript(this.ws);
		const from = this.lastTurn ? turns.findIndex((turn) => turn.id === this.lastTurn) + 1 : 0;
		for (const turn of turns.slice(from)) this.view.turn(turn);
		this.lastTurn = turns[turns.length - 1]?.id ?? this.lastTurn;

		const done = this.entries();
		if (this.options.verbose && this.view.action) {
			// Speaking is already in the conversation; saying it twice reads as the
			// agent repeating itself.
			for (const entry of done.slice(this.shownEntries)) {
				if (!isSpeaking(this.ws.data.config.apps, asAction(entry))) this.view.action(entry);
			}
		}
		this.shownEntries = done.length;
	}

	/** What it is doing right now, in its own words. */
	private doing(): string {
		const done = this.entries();
		const last = done[done.length - 1];
		if (!last) return `working · step ${this.ws.data.step + 1}`;
		const detail = last.args.length > 48 ? `${last.args.slice(0, 48)}…` : last.args;
		return `${last.tool}${detail ? ` ${detail}` : ""}`;
	}

	/** Put back what a resumed session was in the middle of. */
	replay(): void {
		const history = this.options.resumed ? transcript(this.ws) : [];
		if (!history.length) return;
		const recent = history.slice(-REPLAYED);
		if (recent.length < history.length) this.view.note(`⋯ ${history.length - recent.length} earlier message(s)`);
		for (const turn of recent) this.view.turn(turn);
		this.lastTurn = history[history.length - 1]?.id ?? "";
		this.shownEntries = this.entries().length;
	}

	/**
	 * The loop: a line, then steps until it yields, then back for the next line.
	 *
	 * Lines that arrive *during* a run are drained at each step boundary, which is
	 * what makes steering possible — by the time a turn ends, the thing worth
	 * stopping has already happened.
	 */
	async run(): Promise<void> {
		this.replay();
		if (this.options.opening) this.submit(this.options.opening);

		for (;;) {
			if (!this.queue.length && !this.acts.length) {
				if (this.quit) break;
				await new Promise<void>((resolve) => {
					this.wake = resolve;
				});
				this.wake = undefined;
				continue;
			}
			const acted = await this.perform();
			const line = this.queue.shift();
			if (line !== undefined) {
				if (await this.handle(line)) continue;
				this.say(line);
			} else if (!acted) continue;
			if (this.running) continue;

			this.running = true;
			// "Did it say anything" is a question about the conversation, so ask the
			// conversation rather than counting callbacks.
			const before = transcript(this.ws).length;
			let taken = 0;
			try {
				for (; taken < this.options.maxSteps; taken += 1) {
					await this.perform();
					for (const queued of this.queue.splice(0)) {
						if (!(await this.handle(queued))) this.say(queued);
					}
					if (this.quit) break;
					// While the call is in flight the journal holds only what the *last*
					// step did, so showing it here reports finished work as work in
					// progress — a stalled request read as an agent repeating its last
					// action forever. Name the step instead, and let the front end say
					// how long it has been.
					this.view.busy?.({ text: `thinking · step ${this.ws.data.step + 1}` });
					this.stopping = new AbortController();
					// What it is producing, as it produces it. The status line used to
					// show the last thing the *previous* step did, so a four-minute
					// answer read as an agent repeating itself; a character count that
					// climbs reads as an agent writing.
					const report = await step(this.ws, this.stopping.signal, (progress) => {
						const step = ` · step ${this.ws.data.step + 1}`;
						// Once the call has a name, the name is the news — whether the model
						// is still writing its arguments or the tool is already running.
						if (progress.action) {
							const detail = callArgs(JSON.stringify(progress.arguments ?? {}));
							this.view.busy?.({
								text: `${progress.action}${detail ? ` ${detail}` : ""}${step}`,
								action: progress.action,
								arguments: progress.arguments,
							});
							return;
						}
						const size = progress.chars > 999 ? `${(progress.chars / 1000).toFixed(1)}k` : `${progress.chars}`;
						this.view.busy?.({ text: `thinking${step} · ${size} chars` });
					});
					this.drain();
					this.view.busy?.({ text: this.doing() });
					if (report.idle) break;
					if (this.stopping.signal.aborted) break;
				}
			} catch (error) {
				// A stop the person asked for is not an error to report back to them.
				if (!this.stopping?.signal.aborted) {
					this.view.note(`(the agent hit an error: ${error instanceof Error ? error.message : String(error)})`);
				}
			}
			this.running = false;
			// Both of these are the agent's doing, not the person's, so say them
			// rather than letting the prompt come back in silence. Before the status
			// goes idle, because they are the last thing the turn produced and a front
			// end that takes "idle" as "the turn is over" would print them after it.
			const spoke = transcript(this.ws).length > before;
			if (!this.quit) {
				if (!spoke && taken >= this.options.maxSteps) {
					this.view.note(
						`(still working after ${this.options.maxSteps} steps and hasn't said anything — ask it to continue)`,
					);
				} else if (!spoke) {
					this.view.note("(the agent stopped without saying anything)");
				}
			}
			this.view.busy?.(null);
		}
	}
}

/**
 * One tool call's arguments, for a person rather than for a parser.
 *
 * The stored form is the JSON that was sent, and half its width is punctuation:
 * `{"window":"w5","to":"74"}` says `w5` and `74`. Keys that the tool's own name
 * already implies are dropped — `sh` takes a command, `read` takes a path — and
 * the rest keep theirs, because `to=74` means nothing without the `to`.
 */
export function callArgs(raw: string): string {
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
/**
 * The activity log, grouped by step.
 *
 * The grouping is the point. Everything in one step was issued at once and could
 * not inform anything else in it — that is the rule the agent is told and the
 * one a person is trying to check when they open this — and a flat list of calls
 * hides exactly that, since `s29.1` and `s29.2` differ by one character.
 */
export function journalText(entries: Entry[]): string {
	if (!entries.length) return "(nothing done yet)";
	const out: string[] = [];
	let step = -1;
	for (const entry of entries) {
		if (entry.step !== step) {
			step = entry.step;
			out.push(`${out.length ? "\n" : ""}── step ${step} ${"─".repeat(48)}`);
		}
		// `think` carries its whole content in the note and nothing in its
		// arguments, so printing the two on separate lines left the tool sitting
		// alone above a blank. Anything with no arguments takes its first line of
		// note up beside its name.
		const shown = callArgs(entry.args);
		const note = entry.note.split("\n");
		const head = shown || (note.shift() ?? "");
		out.push(`  ${entry.tool.padEnd(13)} ${head}`);
		for (const line of note) out.push(`  ${" ".repeat(13)} ${line}`);
	}
	return out.join("\n");
}
