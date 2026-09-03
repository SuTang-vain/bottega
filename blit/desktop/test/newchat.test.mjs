/** Starting a chat, which is the one path a person cannot get past.
 *
 * This existed and was not tested, and it broke: a helper lost an import, the
 * app still launched, every open chat still worked, and only `＋` was dead. The
 * wire-format test could not see it because a new workspace is made before any
 * of that runs.
 *
 *     node --test test/newchat.test.mjs
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, describe, test } from "node:test";
import { toolsFor } from "@umwelt/core/actions.ts";
import { systemPrompt } from "@umwelt/core/prompt.ts";
import { estimateTokens } from "@umwelt/core/render.ts";
import { createWorkspace, DEFAULT_CONTEXT, screenFor } from "../main/workspaces.js";

const dir = mkdtempSync(join(tmpdir(), "blit-newchat-"));
// The store goes with it, so a test run leaves nothing in anybody's `~/.blit`.
process.env.BLIT_HOME = dir;
// Making a workspace picks a provider by looking for a key, and never uses it —
// nothing here talks to anything. Without this the test would only run on a
// machine that happens to be configured, which is the opposite of a test.
process.env.OPENROUTER_API_KEY ??= "not-a-real-key";

const overheadFor = (config) =>
	estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined)) +
	estimateTokens(JSON.stringify(toolsFor(config.apps)));

describe("＋", () => {
	/** @type {Awaited<ReturnType<typeof createWorkspace>>} */
	let plain;
	/** @type {Awaited<ReturnType<typeof createWorkspace>>} */
	let chosen;

	before(async () => {
		plain = await createWorkspace(dir);
		chosen = await createWorkspace(dir, {
			provider: "faux",
			model: "faux",
			contextBudget: 32_000,
			thinking: "high",
		});
	});

	test("with nothing chosen, the default context buys a screen", () => {
		assert.equal(
			plain.data.config.contextBudget,
			DEFAULT_CONTEXT,
			`default context is ${plain.data.config.contextBudget}`,
		);
		assert.ok(plain.data.viewport.budget > 0, "a fresh workspace has no screen budget");
		// A catalogued model needs nothing held back: what the reply costs is charged
		// against the model's own window, not against the screen.
		assert.equal(
			plain.data.viewport.budget,
			DEFAULT_CONTEXT - overheadFor(plain.data.config),
			`a ${DEFAULT_CONTEXT / 1000}k default should buy ${DEFAULT_CONTEXT - overheadFor(plain.data.config)}, not ${plain.data.viewport.budget}`,
		);
		assert.ok(
			plain.windows.some((win) => win.app === "chat"),
			"a chat you cannot speak in",
		);
	});

	test("with the dialog filled in, the choices stick and the screen fits under them", () => {
		const config = chosen.data.config;
		assert.ok(
			config.provider === "faux" && config.model === "faux",
			`model came out as ${config.provider}/${config.model}`,
		);
		assert.equal(config.contextBudget, 32_000, `context came out as ${config.contextBudget}`);
		assert.equal(config.thinking, "high", `thinking came out as ${config.thinking}`);
		assert.equal(
			chosen.data.viewport.budget,
			screenFor(config),
			"the screen budget is not what the configuration affords",
		);
		assert.ok(chosen.data.viewport.budget < 32_000, "the screen swallowed the whole context, overhead and all");
	});

	test("two new chats are two sessions in the same project, not one reused", () => {
		assert.notEqual(plain.name, chosen.name, "two new chats got the same session");
	});
});
