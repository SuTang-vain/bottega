/** How a session that can be woken, with no conversation, is framed.
 *
 * Whether a session holds a conversation and whether it can be woken are two
 * facts. A host's session sent only events — Raft's — can be woken and holds
 * no conversation: it is neither a chat nor a task handed over once.
 *
 *     node --test src/framing.test.ts
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { raft } from "@bottega/app-raft/index.ts";
import { DEFAULT_APPS } from "@bottega/apps/index.ts";
import { act, fixture } from "@bottega/apps/testing.ts";
import { recordStep, toolsFor } from "@bottega/core/actions.ts";
import { registerApps } from "@bottega/core/app.ts";
import { notify } from "@bottega/core/inbox.ts";
import { overheadTokens, systemPrompt } from "@bottega/core/prompt.ts";
import { renderWindow } from "@bottega/core/render.ts";
import type { Workspace } from "@bottega/core/workspace.ts";

registerApps(raft);

const NO_CHAT = DEFAULT_APPS.filter((app) => app !== "chat");
const FEATURES = { none: undefined, "fresh-screen": ["fresh-screen"], "turn-procedure": ["turn-procedure"] } as const;

/** The turn window of a session that can be woken, fresh, after an event from elsewhere, and after a step that did something. */
async function moments(apps: string[]): Promise<Record<string, string[]>> {
	const { ws } = await fixture({ apps });
	ws.data.interactive = true;
	const turn = () => renderWindow(ws, ws.windows.find((win) => win.app === "turn") ?? assert.fail("no turn window"));
	const fresh = turn();
	notify(ws.root, "ci", { subject: "build", line: "build 12 failed on main", urgency: "wake" });
	const event = turn();
	await step(ws, "tasks_add", { text: "fix the build" });
	return { fresh, event, step: turn() };
}

/** One step by the agent, as the loop takes it: the call applied, then the step counted. */
async function step(ws: Workspace, name: string, args: Record<string, string>): Promise<string> {
	const taken = ws.data.step + 1;
	const note = await act(ws, name, args);
	await recordStep(ws, taken, "", [{ name, arguments: args, note }]);
	ws.data.step = taken;
	return note;
}

describe("a session that can be woken, with no conversation", () => {
	const apps = [...NO_CHAT, "raft"];

	test("is offered `wait`, and told who it works for, with nobody missing and no `solved`", () => {
		assert.ok(toolsFor(apps, true).some((tool) => tool.name === "wait"));
		for (const features of Object.values(FEATURES)) {
			const prompt = systemPrompt(apps, undefined, features, true);
			assert.match(prompt, /messages and events arrive in those apps\s+and wake you/);
			assert.match(prompt, /Whatever arrives next starts your next turn/);
			assert.doesNotMatch(prompt, /not here|solved|Nobody is reading|Say things as you go|the user/);
		}
	});

	test("is shown a turn window that says what arrived, or that nothing did, and closes on `wait`", async () => {
		const shown = await moments(NO_CHAT);
		assert.deepEqual(shown.fresh?.slice(1), [
			"nothing new",
			"you: nothing yet",
			"(nothing new and nothing left unfinished on the screen means the turn is over — call `wait`, or nothing)",
		]);
		assert.deepEqual(shown.event?.slice(1, 3), ["ci: build 12 failed on main", "you: nothing yet"]);
		for (const lines of Object.values(shown)) assert.doesNotMatch(lines.join("\n"), /not here|solved/);
	});

	test("costs `wait` more than a task with the same apps, and less than the same apps with a conversation", () => {
		const woken = overheadTokens(apps, null, undefined, true);
		assert.ok(woken > overheadTokens(apps), `${woken} is no more than a task's ${overheadTokens(apps)}`);
		const talking = overheadTokens([...DEFAULT_APPS, "raft"], null, undefined, true);
		assert.ok(woken < talking, `${woken} is no less than the conversation's ${talking}`);
	});
});
