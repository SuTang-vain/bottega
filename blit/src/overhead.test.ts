/** A budget for the harness's own overhead.
 *
 * The screen budget bounds what the *workspace* costs, and the allocator makes
 * windows compete for it. Nothing bounded the other half — the system prompt and
 * the tool schemas — even though that half is paid on every single request and
 * grows every time an app is added. An app that ships three tools and a
 * paragraph of prompt has spent real context before the agent does anything.
 *
 * So the same discipline applies here: a ceiling, and a breakdown when it is
 * breached, so whoever busts it can see who is spending. Raising the number is a
 * decision, not an accident.
 *
 *     node --test src/overhead.test.ts
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { toolsFor, wmTools } from "./actions.ts";
import { DEFAULT_APPS, getApp } from "./apps/index.ts";
import { screenBudgetFor } from "./models.ts";
import { systemPrompt } from "./prompt.ts";
import { estimateTokens } from "./render.ts";
import { SYSCALLS } from "./syscalls.ts";

/**
 * What the harness may spend before the agent has seen anything.
 *
 * Measured at 4,738 when this was written (1,874 prompt + 2,864 schemas). The
 * headroom is deliberate but finite: roughly two more apps' worth. Past that,
 * something has to earn its place by displacing something else.
 */
const CEILING = 6000;

function schemaTokens(tools: readonly unknown[]): number {
	return estimateTokens(JSON.stringify(tools));
}

/** Who is spending, most expensive first — printed only when the test fails. */
function breakdown(apps: string[]): string {
	const rows: [string, number][] = [
		["system prompt", estimateTokens(systemPrompt(apps))],
		["syscalls", schemaTokens(SYSCALLS)],
		["window controls", schemaTokens(wmTools(apps))],
	];
	for (const name of apps) {
		const tools = getApp(name).tools ?? [];
		if (tools.length) rows.push([`${name} tools`, schemaTokens(tools)]);
	}
	rows.sort((a, b) => b[1] - a[1]);
	return rows.map(([name, cost]) => `    ${name.padEnd(20)} ${cost}`).join("\n");
}

describe("the harness pays for its own context too", () => {
	test("the system prompt and every tool schema fit in the fixed budget", () => {
		const apps = DEFAULT_APPS;
		const prompt = estimateTokens(systemPrompt(apps));
		const schemas = schemaTokens(toolsFor(apps));
		const total = prompt + schemas;
		assert.ok(
			total <= CEILING,
			`fixed overhead is ${total} tok, over the ${CEILING} ceiling\n${breakdown(apps)}\n` +
				"  Either cut something, or raise CEILING deliberately and say why.",
		);
	});

	test("the screen budget comes from the model, and leaves room for its answer", () => {
		const base = { provider: "openrouter", baseUrl: null, thinking: null, workdir: ".", apps: DEFAULT_APPS, order: "stable" as const, retries: 0, instructions: null };
		const overhead =
			estimateTokens(systemPrompt(DEFAULT_APPS)) + schemaTokens(toolsFor(DEFAULT_APPS));

		// A 1M model should be given most of a million, not a constant picked when
		// context windows were smaller — that constant is four fifths waste here
		// and an overflow on a model with a 200k window.
		const big = screenBudgetFor({ ...base, model: "anthropic/claude-opus-5" }, overhead);
		assert.ok(big && big > 500_000, `expected a 1M model to get a large screen, got ${big}`);
		assert.ok(big < 1_000_000 - overhead, "the model's own output has to fit too");

		// Unknown model, or the offline provider: fall back rather than guess.
		assert.equal(screenBudgetFor({ ...base, provider: "faux", model: "faux" }, overhead), null);
		assert.equal(screenBudgetFor({ ...base, model: "nothing/at-all" }, overhead), null);
	});

	test("an app that is switched off costs nothing", () => {
		const withNotes = DEFAULT_APPS;
		const without = withNotes.filter((app) => app !== "notes");
		const cost = (apps: string[]) => estimateTokens(systemPrompt(apps)) + schemaTokens(toolsFor(apps));

		// Not a tautology: the prompt describes apps in prose as well as listing
		// them, and `close` grows a parameter when notes exist. A feature that
		// leaks into the prompt of a workspace that disabled it is a feature the
		// A/B arm cannot actually remove — and then the experiment measures nothing.
		assert.ok(cost(without) < cost(withNotes), "disabling notes did not make the prompt any cheaper");
		assert.doesNotMatch(systemPrompt(without), /note_add/);
		const close = toolsFor(without).find((tool) => tool.name === "close");
		assert.ok(close, "close should exist regardless");
		assert.deepEqual(Object.keys((close.parameters as { properties: object }).properties), ["target"]);
	});
});
