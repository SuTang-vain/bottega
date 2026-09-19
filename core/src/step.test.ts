/** What a step tells a runtime, and what a runtime works out from it.
 *
 * The pieces here used to live in each runtime — bottega's loop and the pi
 * extension each sorted the model's blocks, decided the screen budget and
 * named a run's ending in their own words. Now core says them once, and these
 * pin what it says — and where a step's cache breakpoints go, and that cutting
 * the screen at them changes nothing: no apps, no model, no workspace, because
 * none of it needs one.
 *
 *     node --test src/step.test.ts
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { overheadTokens } from "./prompt.ts";
import { STALL_STOP } from "./render.ts";
import { runEnded, settledOutcome, splitAssistant } from "./step.ts";
import {
	affordableScreen,
	DEFAULT_CONTEXT_BUDGET,
	MIN_WINDOW_BUDGET,
	screenBudget,
	UNKNOWN_MODEL_RESERVE,
} from "./workspace.ts";

describe("splitAssistant", () => {
	test("sorts the model's blocks into text, thinking and calls, in order", () => {
		const call = { type: "toolCall" as const, id: "c1", name: "ls", arguments: { path: "." } };
		const { text, thinking, calls } = splitAssistant([
			{ type: "thinking", thinking: "look first" },
			{ type: "text", text: "opening" },
			call,
			{ type: "text", text: "the directory" },
			{ type: "thinking", thinking: "then read" },
		]);
		assert.equal(text, "opening\nthe directory");
		assert.equal(thinking, "look first\nthen read");
		assert.deepEqual(calls, [call]);
	});

	test("content that is not a list is an empty answer, not a crash", () => {
		assert.deepEqual(splitAssistant(undefined as never), { text: "", thinking: "", calls: [] });
	});
});

describe("how a run ends", () => {
	const stall = { repeats: 1, label: "ls(.)" };

	test("a turn with no calls ends the run: done if the agent ever spoke, idle if not", () => {
		assert.equal(runEnded({ idle: true, spoke: true, stall }), "done");
		assert.equal(runEnded({ idle: true, spoke: false, stall }), "idle");
		assert.equal(settledOutcome(true), "done");
		assert.equal(settledOutcome(false), "idle");
	});

	test("a turn with calls goes on, until the same call has had the same result too often", () => {
		assert.equal(runEnded({ idle: false, spoke: true, stall }), null);
		const circling = { repeats: STALL_STOP, label: "sh(pytest -q)" };
		assert.equal(runEnded({ idle: false, spoke: true, stall: circling }), `looping: sh(pytest -q) ×${STALL_STOP}`);
		// One short of the limit is still a run — the render is warning it.
		assert.equal(runEnded({ idle: false, spoke: false, stall: { ...circling, repeats: STALL_STOP - 1 } }), null);
	});
});

describe("the screen budget", () => {
	test("a known model bounds the screen by what it can hold, less what it may emit", () => {
		const model = { contextWindow: 200_000, maxTokens: 32_000 };
		assert.equal(affordableScreen(model, 6_000), 162_000);
		// Asked for less than that: the asking binds, and nothing is held back.
		assert.equal(screenBudget({ contextBudget: 64_000, model }, 6_000), 58_000);
		// Asked for more: the model binds.
		assert.equal(screenBudget({ contextBudget: 1_000_000, model }, 6_000), 162_000);
	});

	test("an unknown model is the one case that still needs a reserve", () => {
		assert.equal(affordableScreen(null, 6_000), null);
		assert.equal(affordableScreen({ maxTokens: 4_000 }, 6_000), null);
		// Metadata that leaves no room at all is metadata to distrust.
		assert.equal(affordableScreen({ contextWindow: 8_000, maxTokens: 6_000 }, 1_000), null);
		assert.equal(screenBudget({ contextBudget: 32_000 }, 6_000), 32_000 - 6_000 - 8_000);
		assert.equal(screenBudget({ contextBudget: 256_000, model: null }, 6_000), 256_000 - 6_000 - UNKNOWN_MODEL_RESERVE);
		assert.equal(screenBudget({}, 6_000), DEFAULT_CONTEXT_BUDGET - 6_000 - UNKNOWN_MODEL_RESERVE);
		// However small the asking, a screen is never smaller than one window.
		assert.equal(screenBudget({ contextBudget: 1_000 }, 6_000), MIN_WINDOW_BUDGET);
	});
});

describe("the fixed overhead", () => {
	test("is the prompt and the schemas together, and instructions cost too", () => {
		const bare = overheadTokens([]);
		assert.ok(bare > 0);
		assert.ok(overheadTokens([], "Answer in French.") > bare);
		assert.equal(overheadTokens([], null), bare);
	});
});
