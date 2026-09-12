/** Core finds the conversation and the memory by role, not by name. */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { toolsFor } from "@umwelt/core/actions.ts";
import { systemPrompt } from "@umwelt/core/prompt.ts";
import { isSpeaking, personSays, transcript } from "@umwelt/core/roles.ts";
import { fixture } from "./testing.ts";

const workspace = async (apps: string[]) => (await fixture({ apps })).ws;

function noteOn(apps: string[]): boolean {
	const close = toolsFor(apps).find((tool) => tool.name === "close");
	assert.ok(close, "there is always a close tool");
	const properties = (close.parameters as { properties?: Record<string, unknown> }).properties ?? {};
	return "note" in properties;
}

describe("roles", () => {
	test("a run starts with the windows its apps ask for, in the order the apps are listed", async () => {
		const ws = await workspace(["chat", "files", "editor", "terminal", "notes", "tasks", "journal"]);
		assert.deepEqual(
			ws.windows.map((win) => win.app),
			["chat", "files", "notes", "tasks", "journal", "turn"],
			"the turn, core's own, comes last",
		);
		const bare = await workspace(["editor", "terminal"]);
		assert.deepEqual(
			bare.windows.map((win) => win.app),
			["turn"],
		);
	});

	test("the person's words reach whichever app holds the conversation", async () => {
		const ws = await workspace(["chat", "files"]);
		personSays(ws, "hello there", 0);
		assert.deepEqual(
			transcript(ws).map((turn) => [turn.who, turn.text]),
			[["user", "hello there"]],
		);
		const chat = ws.windows.find((win) => win.app === "chat");
		assert.ok(
			chat?.lines.some((line) => line.includes("hello there")),
			"the chat window shows what was said",
		);
		const apps = ws.data.config.apps;
		assert.equal(isSpeaking(apps, { name: "chat_post", arguments: { text: "on it" } }), true);
		assert.equal(isSpeaking(apps, { name: "chat_refresh", arguments: {} }), false);
		assert.equal(isSpeaking(apps, { name: "sh", arguments: { command: "echo post" } }), false);
	});

	test("a workspace whose apps hold no conversation says so instead of losing the words", async () => {
		const ws = await workspace(["files", "editor"]);
		assert.throws(() => personSays(ws, "anyone?", 0), /no conversation/);
		assert.deepEqual(transcript(ws), []);
		assert.equal(isSpeaking(ws.data.config.apps, { name: "chat_post", arguments: { text: "post" } }), false);
	});

	test("the prompt says how to speak and how to keep a finding only where an app answers for it", () => {
		const full = systemPrompt(["chat", "notes", "files"]);
		assert.match(full, /`chat_post` is how you speak/);
		assert.match(full, /Pass a `note` to `close`/);
		const bare = systemPrompt(["files", "editor"]);
		assert.doesNotMatch(bare, /chat_post/);
		assert.doesNotMatch(bare, /notes_add/);
	});

	test("close offers to keep a note only when some app can keep it", () => {
		assert.equal(noteOn(["chat", "files", "notes"]), true);
		assert.equal(noteOn(["chat", "files"]), false);
	});
});
