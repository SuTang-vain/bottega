/** The extension against a stand-in for pi.
 *
 * The whole trick is one handler: before every model call, `context` throws
 * pi's transcript away and returns exactly one user message, the screen. This
 * drives the extension with a fake `ExtensionAPI` that records what it
 * registers and lets the test fire the events pi would, and asserts that the
 * trick is still the trick — and that every tool the world offers is
 * registered under its own name, so the cast on `parameters` cannot drift
 * without a test noticing.
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_APPS, installStandardApps } from "@umwelt/apps/index.ts";
import { toolsFor } from "@umwelt/core/actions.ts";
import extension from "./umwelt.ts";

installStandardApps();

process.env.PI_UMWELT_HOME = mkdtempSync(join(tmpdir(), "umwelt-home-"));
// blit's key file, with one Slack workspace in it: what the desktop's settings would have written.
process.env.BLIT_HOME = mkdtempSync(join(tmpdir(), "blit-home-"));
writeFileSync(join(process.env.BLIT_HOME, ".env"), "UMWELT_KEY_SLACK_ACME=xoxb-acme\n");

type Handler = (event: Record<string, unknown>, ctx: unknown) => Promise<unknown> | unknown;

interface FakeTool {
	name: string;
	execute(id: string, params: Record<string, unknown>): Promise<{ content: { type: string; text: string }[] }>;
}
type Command = { handler: (args: string, ctx: unknown) => Promise<void> };

/** What pi would hand the extension, reduced to what the extension touches. */
function fakePi() {
	const handlers = new Map<string, Handler>();
	const registered: FakeTool[] = [];
	const commands = new Map<string, Command>();
	const active: string[][] = [];
	const messages: unknown[] = [];
	const userMessages: string[] = [];
	const pi = {
		on(event: string, handler: Handler) {
			handlers.set(event, handler);
		},
		registerTool(tool: FakeTool) {
			registered.push(tool);
		},
		setActiveTools(names: string[]) {
			active.push(names);
		},
		registerCommand(name: string, command: Command) {
			commands.set(name, command);
		},
		sendMessage(message: unknown) {
			messages.push(message);
		},
		sendUserMessage(content: string) {
			userMessages.push(content);
		},
	};
	const tools = registered;
	return {
		pi,
		handlers,
		tools,
		get names() {
			return registered.map((tool) => tool.name);
		},
		commands,
		active,
		messages,
		userMessages,
	};
}

function fakeCtx(cwd: string, hasUI = false) {
	const status: string[] = [];
	const notices: string[] = [];
	return {
		cwd,
		hasUI,
		mode: hasUI ? "tui" : "print",
		model: undefined,
		sessionManager: { getSessionId: () => "test-session" },
		ui: {
			setStatus: (_key: string, text: string) => {
				status.push(text);
			},
			notify(text: string) {
				notices.push(text);
			},
		},
		waitForIdle: async () => {},
		status,
		notices,
	};
}

test("every tool of the world is registered, and pi is told to use only those", () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const expected = toolsFor(DEFAULT_APPS).map((tool) => tool.name);
	assert.deepEqual(fake.names, expected);
	assert.ok(fake.handlers.has("context"));
	assert.ok(fake.handlers.has("before_agent_start"));
	assert.ok(fake.handlers.has("turn_end"));
	assert.ok(fake.handlers.has("session_before_compact"));
});

test("before a model call the context is exactly one user message: the screen", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const cwd = mkdtempSync(join(tmpdir(), "umwelt-work-"));
	const ctx = fakeCtx(cwd);

	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	assert.deepEqual(
		fake.active.at(-1),
		toolsFor(DEFAULT_APPS).map((tool) => tool.name),
	);

	const started = (await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", prompt: "find out why the build is slow", systemPrompt: "pi's own" },
		ctx,
	)) as { systemPrompt: string };
	assert.match(started.systemPrompt, /no conversation history/);

	const result = (await fake.handlers.get("context")?.(
		{ type: "context", messages: [{ role: "user" }, { role: "assistant" }] },
		ctx,
	)) as {
		messages: { role: string; content: string }[];
	};
	assert.equal(result.messages.length, 1);
	assert.equal(result.messages[0]?.role, "user");
	// The screen carries the person's words, in the chat window, and nothing of
	// pi's transcript.
	assert.match(result.messages[0]?.content ?? "", /find out why the build is slow/);
	assert.match(result.messages[0]?.content ?? "", /w1 chat/);
	assert.doesNotMatch(result.messages[0]?.content ?? "", /assistant/);

	// Compaction is refused: nothing accumulates, so there is nothing to compact.
	const compact = (await fake.handlers.get("session_before_compact")?.({ type: "session_before_compact" }, ctx)) as {
		cancel: boolean;
	};
	assert.equal(compact.cancel, true);
});

/** One tool call, the way pi would make it, and the note it came back with. */
async function call(fake: ReturnType<typeof fakePi>, name: string, params: Record<string, unknown>): Promise<string> {
	const tool = fake.tools.find((candidate) => candidate.name === name);
	assert.ok(tool, `pi has no tool '${name}'`);
	const result = await tool.execute(`${name}-${Date.now()}`, params);
	return result.content[0]?.text ?? "";
}

/** The screen the next call would carry. */
async function screen(fake: ReturnType<typeof fakePi>, ctx: unknown): Promise<string> {
	const result = (await fake.handlers.get("context")?.({ type: "context", messages: [] }, ctx)) as {
		messages: { content: string }[];
	};
	return result.messages[0]?.content ?? "";
}

test("every standard app works under pi: the agent through its tools, the person through /act", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const cwd = mkdtempSync(join(tmpdir(), "umwelt-work-"));
	writeFileSync(join(cwd, "main.py"), "print(1)\n");
	// A person at the terminal: the board is on, as on the desktop.
	const ctx = fakeCtx(cwd, true);

	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", prompt: "ship 0.2", systemPrompt: "pi's own" },
		ctx,
	);
	let shown = await screen(fake, ctx);
	assert.match(shown, /user: ship 0\.2/);
	assert.match(shown, /board/, "with a person present the board is on");

	// The agent, app by app. Each note is what pi would show as the tool's result.
	assert.match(await call(fake, "ls", { path: "." }), /main\.py|1 entr/);
	assert.match(await call(fake, "read", { path: "main.py" }), /main\.py/);
	assert.match(await call(fake, "write", { path: "hello.txt", content: "hi\n" }), /hello\.txt/);
	assert.equal(readFileSync(join(cwd, "hello.txt"), "utf8"), "hi\n", "the editor writes the real file");
	assert.match(await call(fake, "sh", { command: "echo from-the-terminal" }), /from-the-terminal|exit|\$/);
	assert.match(await call(fake, "note_add", { text: "the build is slow because of the tests" }), /n1|note/);
	assert.match(
		await call(fake, "task_add", { project: "0.2", text: "write the changelog", acceptance: "it lists every PR" }),
		/t1/,
	);
	assert.match(await call(fake, "app", { app: "board", input: 'add "tag the release" | the tag exists' }), /b1 added/);
	assert.match(await call(fake, "app", { app: "chat", input: "post on it" }), /posted|sent|said/i);
	assert.equal(fake.messages.length, 1, "what the agent posts is shown to the person as a message of its own");

	await fake.handlers.get("turn_end")?.(
		{ type: "turn_end", message: { role: "assistant", content: [{ type: "text", text: "" }] } },
		ctx,
	);
	shown = await screen(fake, ctx);
	// Every app's window is on the screen with what the agent did in it.
	assert.match(shown, /hello\.txt/, "files");
	assert.match(shown, /print\(1\)/, "editor");
	assert.match(shown, /from-the-terminal/, "terminal");
	assert.match(shown, /the build is slow/, "notes");
	assert.match(shown, /write the changelog/, "tasks");
	assert.match(shown, /tag the release/, "board");
	assert.match(shown, /agent \(you\): on it/, "chat");
	assert.match(shown, /\[agent \(you\)\] write\(/, "the journal says whose each action was");

	// The person, through the same door: the board changes, the journal says
	// so as theirs, and a turn is started for the agent to look.
	const act = fake.commands.get("act");
	assert.ok(act, "the person has /act");
	await act.handler('board add "write the announcement" | it is on the blog', ctx);
	assert.match(ctx.notices.at(-1) ?? "", /b2 added/);
	assert.equal(fake.userMessages.length, 1, "a person's act wakes the agent");
	// The turn it starts is not the person speaking: nothing lands in the chat.
	await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", prompt: fake.userMessages[0], systemPrompt: "pi's own" },
		ctx,
	);
	shown = await screen(fake, ctx);
	assert.match(shown, /write the announcement/);
	assert.match(shown, /\[user\] app\(app=board/, "the journal marks the person's action as theirs");
	assert.doesNotMatch(shown, /user: \(user · board/, "the act is not a message");

	// A refused act is a line in the board's own window, told to the person
	// too, and still a change the agent is woken to see.
	await act.handler("board done b9", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /no item 'b9'/);
	assert.equal(fake.userMessages.length, 2);
	// The wrong shape is told what the right one is, and wakes nobody.
	await act.handler("board", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /usage/);
	assert.equal(fake.userMessages.length, 2);
});

test("headless, there is no person, so no board", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const cwd = mkdtempSync(join(tmpdir(), "umwelt-work-"));
	const ctx = { ...fakeCtx(cwd, false), sessionManager: { getSessionId: () => "headless" } };
	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	await fake.handlers.get("before_agent_start")?.({ type: "before_agent_start", prompt: "go", systemPrompt: "" }, ctx);
	const shown = await screen(fake, ctx);
	assert.doesNotMatch(shown, /board/);
});

test("Slack is blit's: the accounts in blit's key file, chosen per session with /slack", async () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const cwd = mkdtempSync(join(tmpdir(), "umwelt-work-"));
	const ctx = { ...fakeCtx(cwd, true), sessionManager: { getSessionId: () => "slack-session" } };
	await fake.handlers.get("session_start")?.({ type: "session_start", reason: "startup" }, ctx);
	const slackCommand = fake.commands.get("slack");
	assert.ok(slackCommand, "the person has /slack");

	await slackCommand.handler("", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /off · accounts: acme/, "the account blit knows is offered here");

	await slackCommand.handler("nobody", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /no account 'nobody'/);

	await slackCommand.handler("acme", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /speaking as acme/);
	const started = (await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", prompt: "say hi in #general", systemPrompt: "" },
		ctx,
	)) as { systemPrompt: string };
	assert.match(started.systemPrompt, /slack/, "the app is on, so the prompt names it");

	await slackCommand.handler("off", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /slack: off/);
	const again = (await fake.handlers.get("before_agent_start")?.(
		{ type: "before_agent_start", prompt: "and now?", systemPrompt: "" },
		ctx,
	)) as { systemPrompt: string };
	assert.doesNotMatch(again.systemPrompt, /slack/);
});
