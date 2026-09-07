/** The backend contract: the least a chat service has to be able to say.
 *
 * `channels` projects a service it does not own into windows, and every service
 * spells the same four questions differently. This is the seam: an adapter turns
 * each question into an **argv**, and turns the answer back into the shapes
 * below. Nothing above this line knows what Slack is, and nothing below it knows
 * what a window is.
 *
 * Two properties are deliberate.
 *
 * An adapter returns argv, and never a shell string. The app spawns it directly,
 * so a message containing a backtick, a quote or a newline is an *argument* and
 * cannot become syntax. The alternative — building a command line and handing it
 * to bash — is a shell injection with the agent holding the pen.
 *
 * And an adapter is only ever a *translation*. It does not decide what a window
 * shows, when to refresh, or what a channel is called on screen. That way a
 * second service is a file of argv builders and JSON readers, and not a second
 * copy of the app.
 */

import { spawn } from "node:child_process";
import type { Workspace } from "@umwelt/core/app.ts";

export interface Channel {
	/** The service's own id. Every other call takes this, not the name. */
	id: string;
	/** What a person calls it, without a leading `#`. */
	name: string;
	topic?: string;
	/**
	 * Whether this token can actually read it.
	 *
	 * A directory listing and a reading right are different questions, and Slack
	 * answers the first for channels it will refuse the second on. Saying so in
	 * the list is the difference between an agent that picks a channel it can
	 * open and one that discovers the refusal one call at a time.
	 */
	member?: boolean;
}

export interface Message {
	/** The service's own id for this message — and the handle a reply needs. */
	ts: string;
	/**
	 * Who said it: a display name where the service hands one over, otherwise
	 * whatever id it gave. `users()` is what turns the second into the first, and
	 * the app does that mapping because it is the app that holds the cache.
	 */
	who: string;
	text: string;
	/** Seconds since the epoch, for rendering a time. */
	at?: number;
	/** How many replies hang off this message, when it heads a thread. */
	replies?: number;
	/** The `ts` of the message this one is a reply to, when it is inside a thread. */
	thread?: string;
}

/**
 * What a chat service has to be able to do.
 *
 * These return *objects*, not argv, and that inversion is what makes a second
 * kind of service possible at all. The first version had every operation return
 * a command line for the app to spawn, which reads well while every service is
 * an HTTP API behind `curl` and stops working the moment one is not: the
 * conversation with the person is a log in this process, and asking it to
 * produce argv would be asking it to spawn a copy of the program it is inside.
 *
 * Nothing testable was given up. The seam the tests hold on to is `run` below —
 * the one function that starts a process — and Slack's adapter still builds argv
 * and still parses what comes back, so a wrong query parameter or a mis-sorted
 * history is still a failing test. What moved is where the argv *lives*: inside
 * the adapter, which is a fact about Slack's transport, rather than in the
 * interface, which is about what a chat service is.
 *
 * The `Workspace` argument is for a backend whose store is this session — the
 * local one. Slack ignores it. It is wider than it should be, for the same
 * reason `RunCtx` is: narrowing it is the work that has to happen before an app
 * can be a separately installed thing, and it has not happened yet.
 */
export interface Backend {
	/** The app's name, which is the service's: `app(slack, "open #eng")`. */
	name: string;
	/** The service's name for a person: `Slack`. */
	label?: string;
	/** What the service is, said to a person choosing whether a chat has it. */
	about?: string;
	/**
	 * One clause for the app catalog, saying what this service's channels *are*.
	 *
	 * The backend's to write, because this is the one thing two chat services do
	 * not share. Slack has public and private channels in a flat workspace;
	 * Discord has text channels grouped into categories inside a server, and a
	 * "channel" there is not quite the same object. The machinery above is
	 * identical for both, and the sentence introducing it is not.
	 */
	description: string;
	/**
	 * There is exactly one conversation here, so nothing has to name it.
	 *
	 * A chat with the person you are working for is a chat service with one DM in
	 * it, and every verb that takes a `<channel>` would be asking the agent to
	 * type the same word every time — on the single most frequent action it takes
	 * all session. So a solo service spells it `post <text>`, and has no channel
	 * list to open.
	 */
	solo?: boolean;
	/** Anything that must be true before a call can be made: a token, a login. */
	check?(at: Workspace): string | undefined;
	/** How this app's windows behave in the layout, where the default is wrong. */
	defaults?: Partial<AppDefaults>;

	channels(at: Workspace): Promise<Channel[]>;
	history(at: Workspace, channel: string, limit: number): Promise<Message[]>;
	/** Where a service has threads. A local chat does not, so it says nothing. */
	replies?(at: Workspace, channel: string, root: string, limit: number): Promise<Message[]>;
	/**
	 * Send it. Throwing is how a refusal arrives.
	 *
	 * Whatever a service answers has to be *read* rather than assumed, which is
	 * not obvious from here: `chat.postMessage` reports a refusal in the body with
	 * a 200 beside it, so an adapter that discards the answer reports a message
	 * that never left as sent, and the agent waits for a reply to it.
	 */
	post(at: Workspace, channel: string, text: string, thread?: string): Promise<void>;
	/**
	 * Become able to read a channel, where that is something an identity can do
	 * to itself. A Slack bot can join a public channel; nobody can self-join a
	 * private one, and Discord has no equivalent at all — hence optional.
	 */
	join?(at: Workspace, channel: string): Promise<void>;
	/** Who is who. Optional: a service whose messages carry names needs no map. */
	users?(at: Workspace): Promise<Record<string, string>>;
}

/** The layout facts an app of this kind may override. */
interface AppDefaults {
	budget: number;
	locked: boolean;
	minContent: number;
	maxContent: number;
}

export class BackendError extends Error {}

/** How long any one call to the service may take before it is given up on. */
const TIMEOUT = 30;

export type Exec = (argv: string[], seconds?: number, input?: string) => Promise<string>;

/**
 * Run one backend call.
 *
 * Swappable so the tests can drive the whole app — verbs, windows, rendering —
 * without a network or a token, which is the only way any of this is testable
 * before somebody has a workspace to point it at. Same reason `workspace.ts`
 * takes its `minContent` source from outside rather than importing the registry.
 */
let exec: Exec = spawnExec;

export function setExec(fn: Exec | null): void {
	exec = fn ?? spawnExec;
}

export function run(argv: string[], seconds = TIMEOUT, input?: string): Promise<string> {
	if (!argv.length) throw new BackendError("backend produced no command");
	return exec(argv, seconds, input);
}

function spawnExec(argv: string[], seconds = TIMEOUT, input?: string): Promise<string> {
	return new Promise((done, fail) => {
		const child = spawn(argv[0] as string, argv.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
		// What the adapter would not put on the command line — a bearer token —
		// goes down the pipe and the pipe is closed, so a program that reads
		// stdin to the end gets the whole of it and nothing waits.
		child.stdin.end(input ?? "");
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			child.kill("SIGKILL");
			fail(new BackendError(`${argv[0]} did not answer within ${seconds}s`));
		}, seconds * 1000);

		child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			// The usual failure by a mile: the CLI this adapter is written against is
			// not installed. Say which program, because the agent can fix that.
			fail(new BackendError(`cannot run ${argv[0]}: ${error.message}`));
		});
		child.on("close", (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			const stderr = Buffer.concat(err).toString().trim();
			if (code !== 0) return fail(new BackendError(stderr || `${argv[0]} exited ${code}`));
			done(Buffer.concat(out).toString());
		});
	});
}
