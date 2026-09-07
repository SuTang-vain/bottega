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
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_APPS, installStandardApps } from "@umwelt/apps/index.ts";
import { toolsFor } from "@umwelt/core/actions.ts";
import extension from "./umwelt.ts";

installStandardApps();

process.env.PI_UMWELT_HOME = mkdtempSync(join(tmpdir(), "umwelt-home-"));

type Handler = (event: Record<string, unknown>, ctx: unknown) => Promise<unknown> | unknown;

/** What pi would hand the extension, reduced to what the extension touches. */
function fakePi() {
	const handlers = new Map<string, Handler>();
	const tools: string[] = [];
	const active: string[][] = [];
	const messages: unknown[] = [];
	const pi = {
		on(event: string, handler: Handler) {
			handlers.set(event, handler);
		},
		registerTool(tool: { name: string }) {
			tools.push(tool.name);
		},
		setActiveTools(names: string[]) {
			active.push(names);
		},
		registerCommand() {},
		sendMessage(message: unknown) {
			messages.push(message);
		},
	};
	return { pi, handlers, tools, active, messages };
}

function fakeCtx(cwd: string) {
	const status: string[] = [];
	return {
		cwd,
		model: undefined,
		sessionManager: { getSessionId: () => "test-session" },
		ui: {
			setStatus: (_key: string, text: string) => {
				status.push(text);
			},
			notify() {},
		},
		status,
	};
}

test("every tool of the world is registered, and pi is told to use only those", () => {
	const fake = fakePi();
	extension(fake.pi as never);
	const expected = toolsFor(DEFAULT_APPS).map((tool) => tool.name);
	assert.deepEqual(fake.tools, expected);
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
