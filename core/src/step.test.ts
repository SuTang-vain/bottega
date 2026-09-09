/** What a step tells a runtime, and what a runtime works out from it.
 *
 * The pieces here used to live in each runtime — blit's loop and the pi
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
import { cacheMarks, runEnded, settledOutcome, splitAssistant, splitForCache } from "./step.ts";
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

describe("where the cache breakpoints go", () => {
	const BIG = 1_000_000;

	test("nothing is marked until there is a cacheable block", () => {
		assert.deepEqual(cacheMarks(0, 4000, BIG), [], "a block Anthropic will not cache is a wasted breakpoint");
		assert.deepEqual(cacheMarks(0, 9000, BIG), [9000]);
	});

	test("the deep mark holds what is already cached", () => {
		// The screens still agree past the old mark, so it stays as the floor.
		assert.equal(cacheMarks(6000, 6200, BIG)[0], 6000);
		assert.equal(cacheMarks(6000, 20000, BIG)[0], 6000);
	});

	test("the near mark extends as far as the screens agree, when that is worth a block", () => {
		assert.deepEqual(cacheMarks(6000, 20000, BIG), [6000, 20000], "an extension worth caching should be taken");
		assert.deepEqual(cacheMarks(6000, 8000, BIG), [6000], "and a sliver should not spend a breakpoint");
	});

	test("a shrunken prefix drops to what still matches", () => {
		assert.deepEqual(cacheMarks(20000, 9000, BIG), [9000]);
		assert.deepEqual(cacheMarks(20000, 100, BIG), [20000], "too little in common to mark anything new");
	});

	test("a mark past the end of the screen is not a mark", () => {
		assert.deepEqual(cacheMarks(0, 9000, 9000), []);
	});
});

describe("cutting the screen into blocks does not change the screen", () => {
	// The model must see the same characters it would have seen as one block, and
	// the block framing itself goes into the cache key — so a screen that renders
	// differently depending on where it was cut is a screen whose prefix moves for
	// reasons the window manager cannot see. This was verified by hand on the wire
	// once and never held anywhere; now it is held here.
	const screen = ["─── w1 chat ───", "hello", "", "─── w2 terminal ───", "$ ls", "a  b  c", ""].join("\n");

	test("whatever the cuts, the blocks concatenate to exactly the input", () => {
		for (const marks of [[], [1], [screen.length - 1], [10], [10, 25], [25, 10], [10, 10], [0, 10, screen.length]]) {
			const joined = splitForCache(screen, marks)
				.map((b) => b.text)
				.join("");
			assert.equal(joined, screen, `cuts at ${marks.join(",")} changed the screen`);
		}
	});

	test("every cut point is a breakpoint, and the tail is not", () => {
		const cut = splitForCache(screen, [10, 25]);
		assert.deepEqual(
			cut.map((b) => b.cacheControl ?? false),
			[true, true, false],
		);
	});

	test("a cut outside the text is dropped rather than producing an empty block", () => {
		assert.equal(splitForCache(screen, [0]).length, 1, "a cut at zero is not a cut");
		assert.equal(splitForCache(screen, [screen.length]).length, 1, "a cut at the end is not a cut");
		assert.ok(splitForCache(screen, [10, 10, 10]).every((b) => b.text.length > 0));
	});
});
