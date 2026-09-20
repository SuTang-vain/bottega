/** The session loop, with a presenter that only writes things down.
 *
 * The desktop is this loop plus a way of drawing it, so this is where the
 * behaviour is checked without a window: what a typed line does, what the
 * slash commands do, and what the person is told when the agent says nothing.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { installStandardApps } from "@bottega/apps/index.ts";
import { bootstrapWorkspace } from "@bottega/core/actions.ts";
import type { Turn } from "@bottega/core/app.ts";
import { transcript } from "@bottega/core/roles.ts";
import { Workspace, type WorkspaceConfig } from "@bottega/core/workspace.ts";
import { bottegaStore } from "@bottega/host/store.ts";
import { step } from "./loop.ts";
import type { Runtime } from "./runtime.ts";
import { COMMANDS, type Doc, type Doing, type Entry, type Presenter, Session } from "./session.ts";

installStandardApps();

const roots: string[] = [];
process.env.BOTTEGA_HOME = mkdtempSync(join(tmpdir(), "bottega-home-"));
roots.push(process.env.BOTTEGA_HOME);

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A presenter that keeps what it was told, so a test can read it back. */
class Recorder implements Presenter {
	turns: Turn[] = [];
	actions: Entry[] = [];
	notes: string[] = [];
	docs: Doc[] = [];
	busyStates: (string | null)[] = [];
	/** Called when a turn ends — where a real front end goes back to waiting. */
	onIdle: (() => void) | undefined;

	turn(turn: Turn): void {
		this.turns.push(turn);
	}
	action(entry: Entry): void {
		this.actions.push(entry);
	}
	note(text: string): void {
		this.notes.push(text);
	}
	show(doc: Doc): void {
		this.docs.push(doc);
	}
	busy(what: Doing | null): void {
		this.busyStates.push(what?.text ?? null);
		if (what === null) this.onIdle?.();
	}
}

async function fixture(turns: string[] = []): Promise<{ ws: Workspace; view: Recorder }> {
	const root = mkdtempSync(join(tmpdir(), "bottega-session-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	writeFileSync(join(workdir, "data.py"), "def line_total(q, p):\n    return q + p\n");
	const config: WorkspaceConfig = {
		provider: "faux",
		model: "faux",
		workdir,
		apps: ["chat", "files", "editor", "terminal", "notes", "tasks", "journal"],
		order: "stable",
	};
	const ws = await bootstrapWorkspace(Workspace.newSessionId(), config, {
		store: bottegaStore(),
		budget: 8000,
		cwd: workdir,
	});
	for (const turn of turns) ws.pushScript(turn);
	return { ws, view: new Recorder() };
}

describe("a model call that never answers", () => {
	test("gives up when the provider goes quiet, not when the answer is long", async () => {
		// The provider that hangs: a connection that stays open and sends nothing.
		// This is what a real session did for five minutes, looking from the outside
		// like an agent repeating its last action.
		const server = createServer(() => {});
		await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
		const port = (server.address() as { port: number }).port;

		const { ws } = await fixture();
		ws.data.config.provider = "anthropic";
		ws.data.config.model = "claude-opus-5";
		ws.data.config.runtime = { baseUrl: `http://127.0.0.1:${port}`, thinking: null, retries: 0 } satisfies Runtime;
		process.env.ANTHROPIC_API_KEY ??= "not-a-real-key";

		// No caller signal: this is the deadline inside `step` and nothing else.
		const started = Date.now();
		process.env.BOTTEGA_IDLE_TIMEOUT_MS = "2000";
		await assert.rejects(
			() => step(ws),
			(error: Error) => /anthropic went quiet for 2s/.test(error.message),
			"a hung provider must end the step by itself, and say why",
		);
		delete process.env.BOTTEGA_IDLE_TIMEOUT_MS;
		assert.ok(Date.now() - started < 20_000, "it must not wait on the socket");
		server.close();
	});

	test("leaving ends the call, rather than waiting for it", async () => {
		// Quitting used to cost whatever was left of the request in flight: `leave`
		// set a flag that is next read *after* `step` returns, so a front end that
		// asked to close waited on the model — measured at six and a half seconds
		// against a provider that had gone quiet, and unbounded against one that
		// was simply slow. `interrupt`, the weaker verb, ended the same call at
		// once. This is that asymmetry, and it is a person watching an app that
		// will not close.
		const server = createServer(() => {});
		await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
		const port = (server.address() as { port: number }).port;

		const { ws, view } = await fixture();
		ws.data.config.provider = "anthropic";
		ws.data.config.model = "claude-opus-5";
		ws.data.config.runtime = { baseUrl: `http://127.0.0.1:${port}`, thinking: null, retries: 0 } satisfies Runtime;
		process.env.ANTHROPIC_API_KEY ??= "not-a-real-key";
		// Long enough that nothing but `leave` can plausibly end this call — a pass
		// is 35ms and this is eight seconds — and short enough that whoever breaks
		// it again waits eight seconds for the red, not two minutes.
		process.env.BOTTEGA_IDLE_TIMEOUT_MS = "8000";

		const session = new Session(ws, view, { maxSteps: 1 });
		session.submit("hello");
		const running = session.run();
		// Not "a moment later" — until the request is provably open, or this would
		// be measuring a session that had not started one.
		for (
			let waited = 0;
			waited < 5000 && !view.busyStates.some((state) => state?.startsWith("thinking"));
			waited += 25
		) {
			await new Promise<void>((resolve) => setTimeout(resolve, 25));
		}
		assert.ok(
			view.busyStates.some((state) => state?.startsWith("thinking")),
			"no call was ever in flight",
		);

		const started = Date.now();
		session.leave();
		await running;
		const waited = Date.now() - started;
		delete process.env.BOTTEGA_IDLE_TIMEOUT_MS;
		server.close();

		assert.ok(waited < 2000, `leaving waited ${waited}ms on a call that never answers`);
		// And nothing was left half-done: a step writes the workspace once, after
		// its actions, so a call abandoned here cost only the reply.
		assert.equal(ws.data.step, 0);
	});
});

describe("session", () => {
	test("a typed line reaches the agent, and what it says comes back", async () => {
		const { ws, view } = await fixture([
			'think: read it first\naction: read {"path": "data.py"}',
			'action: chat_post {"text": "it adds where it should multiply"}',
		]);
		const session = new Session(ws, view, { maxSteps: 4 });
		session.submit("what is wrong with data.py?");
		// A front end leaves when its window closes; a test leaves when the turn does.
		view.onIdle = () => session.leave();
		await session.run();

		// The person's line and the agent's reply, in that order, and nothing else:
		// thinking and plain text have no window, so from out here they did not
		// happen.
		assert.deepEqual(
			view.turns.map((turn) => `${turn.who}: ${turn.text}`),
			["user: what is wrong with data.py?", "agent: it adds where it should multiply"],
		);
		// The line is in the window the agent reads, not in a copy beside it.
		const chat = ws.windows.find((win) => win.app === "chat");
		assert.ok(chat);
		assert.equal(transcript(ws).length, 2);
		// Actions are shown as they happen, minus the reply, which is already above.
		assert.ok(view.actions.some((entry) => entry.tool === "read"));
		assert.ok(!view.actions.some((entry) => entry.tool === "chat_post"));
		// Busy goes back to idle at the end of the turn, or the status line lies.
		assert.equal(view.busyStates.at(-1), null);
	});

	test("a session with a person in it says so, because it changes the screen", async () => {
		const { ws, view } = await fixture();
		assert.notEqual(ws.data.interactive, true, "a fresh workspace is not interactive");
		const session = new Session(ws, view, { maxSteps: 1 });
		assert.equal(session.ws.data.interactive, true);
		// It has to survive the save, or `bottega render` on this session would show a
		// screen the agent never saw.
		session.leave();
		await session.run();
		assert.equal(Workspace.open(ws.store, ws.name, ws.data.config.workdir).data.interactive, true);
	});

	test("every slash command works, and an unknown one says what does", async () => {
		const { ws, view } = await fixture();
		const session = new Session(ws, view, { maxSteps: 1 });
		const running = session.run();

		session.submit("/screen");
		session.submit("/journal");
		session.submit("/nope");
		session.leave();
		await running;

		assert.deepEqual(
			view.docs.map((doc) => doc.kind),
			["screen", "journal"],
		);
		// `/screen` is the actual prompt body, not a description of it.
		assert.match(view.docs[0]?.body ?? "", /WORKSPACE · workdir/);
		// An unknown command lists the real ones, from the same table that dispatches.
		const unknown = view.notes.find((note) => note.includes("unknown command '/nope'"));
		assert.ok(unknown, "an unknown command should be refused by name");
		for (const command of COMMANDS) assert.match(unknown, new RegExp(`/${command.name}\\b`));
	});

	test("a line beginning with // is a message, not a command", async () => {
		const { ws, view } = await fixture();
		const session = new Session(ws, view, { maxSteps: 1 });
		session.submit("//screen is a filename, not the command");
		view.onIdle = () => session.leave();
		await session.run();

		assert.equal(view.docs.length, 0, "`//` must not run anything");
		assert.equal(view.turns[0]?.text, "//screen is a filename, not the command");
	});

	test("/new starts another session and the last one stays on disk", async () => {
		const { ws, view } = await fixture();
		const session = new Session(ws, view, { maxSteps: 1 });
		session.submit("remember this");
		view.onIdle = () => {
			session.submit("/new");
			session.leave();
		};
		await session.run();

		assert.notEqual(session.ws.name, ws.name, "the session should have been replaced");
		assert.equal(transcript(session.ws).length, 0);
		const here = Workspace.sessions(ws.store, ws.data.config.workdir).map((found) => found.id);
		assert.ok(here.includes(ws.name), "the old session must still be listed");
		assert.ok(here.includes(session.ws.name));
	});

	test("silence is reported, because a prompt coming back in silence is not an answer", async () => {
		// One scripted turn that does something and says nothing at all.
		const { ws, view } = await fixture(['action: read {"path": "data.py"}']);
		const session = new Session(ws, view, { maxSteps: 1 });
		session.submit("look at data.py");
		view.onIdle = () => session.leave();
		await session.run();

		assert.ok(
			view.notes.some((note) => note.includes("hasn't said anything") || note.includes("without saying anything")),
			`expected a note about silence, got: ${view.notes.join(" | ")}`,
		);
	});
});
