/** The turn window says whose move it is, and `wait` ends the turn.
 *
 *     node --test turn.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace, personActs, recordStep, toolsFor, yieldsTurn } from "./actions.ts";
import { type AppDef, type Conversation, type JsonObject, registerApps, type Turn, Type, verb } from "./app.ts";
import { notify } from "./inbox.ts";
import { systemPrompt } from "./prompt.ts";
import { renderWorkspace, STALL_REFUSE, stall } from "./render.ts";
import { personSays } from "./roles.ts";
import { envStore } from "./store.ts";
import { holdSilentEnd } from "./turn.ts";
import type { Workspace } from "./workspace.ts";

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** The smallest conversation: a log in the window's state, `say` to speak into it. */
const said = (action: { name: string }) => action.name === "say";
const role: Conversation = {
	speak: "`say`",
	hear(text, ctx) {
		const win = ctx.ws.windows.find((entry) => entry.app === "talk");
		if (win) (win.state.turns as Turn[]).push({ id: `m${Date.now()}`, step: ctx.step, who: "user", text });
	},
	said,
	turns: (ws) => (ws.windows.find((entry) => entry.app === "talk")?.state.turns as Turn[]) ?? [],
};
const talk: AppDef = {
	name: "talk",
	summary: "a chat",
	defaults: { budget: 200, anchor: "bottom", locked: true },
	openAtStart: "",
	verbs: [
		verb({
			name: "say",
			tool: "say",
			description: "Say it.",
			params: Type.Object({ text: Type.String() }),
			run({ text }, ctx) {
				const win = ctx.ws.windows.find((entry) => entry.app === "talk");
				if (!win) return "no window";
				(win.state.turns as Turn[]).push({ id: `m${Date.now()}`, step: ctx.step, who: "agent", text });
				return "said";
			},
		}),
	],
	open(_arg, win) {
		win.state.turns = [];
	},
	conversation: role,
};
/** An app with one plain verb, so the turn window has something to report. */
const knob: AppDef = {
	name: "knob",
	summary: "a knob",
	verbs: [{ name: "twist", description: "Twist it.", run: () => "twisted once" }],
};
registerApps(talk, knob);

async function workspace(apps = ["talk", "knob"]): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-turn-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	const config = { provider: "faux", model: "faux", workdir, apps, order: "stable" as const };
	return bootstrapWorkspace("turn", config, { store: envStore(root), cwd: root });
}

/** A session with no conversation that what arrives can wake: a host's, sent only events. */
async function woken(): Promise<Workspace> {
	const ws = await workspace(["knob"]);
	ws.data.interactive = true;
	return ws;
}

const call = (name: string, args: JsonObject = {}) => ({
	type: "toolCall" as const,
	id: "t",
	name,
	arguments: args,
});

/** The turn window's block alone. */
function turnBlock(ws: Workspace): string {
	const screen = renderWorkspace(ws);
	const start = screen.indexOf("turn · since your last step");
	assert.notEqual(start, -1, `no turn window:\n${screen}`);
	const end = screen.indexOf("\n─── screen", start);
	return screen.slice(start, end);
}

/** One step by the agent, as the loop takes it: the calls applied, then the step counted. */
async function step(ws: Workspace, ...calls: { name: string; args?: JsonObject }[]): Promise<string[]> {
	const taken = ws.data.step + 1;
	const actions = [];
	for (const entry of calls) {
		const result = await applyAction(ws, call(entry.name, entry.args ?? {}));
		actions.push({ name: entry.name, arguments: entry.args ?? {}, note: result.note });
	}
	await recordStep(ws, taken, "", actions);
	ws.data.step = taken;
	return actions.map((action) => action.note);
}

describe("the turn window", () => {
	test("is in every session, before anything has happened", async () => {
		const ws = await workspace();
		const block = turnBlock(ws);
		assert.match(block, /user: nothing yet/);
		assert.match(block, /you: nothing yet/);
		assert.match(block, /locked/);
	});

	test("says the user is waiting, then that the agent answered", async () => {
		const ws = await workspace();
		personSays(ws, "hello?");
		assert.match(turnBlock(ws), /user: 1 unanswered message\(s\) in the chat/);
		await step(ws, { name: "say", args: { text: "hi" } });
		const block = turnBlock(ws);
		assert.match(block, /user: nothing new/);
		assert.match(block, /you, since it: posted at step 1; nothing since/);
	});

	test("carries what the agent did since, with results, and counts the silence", async () => {
		const ws = await workspace();
		personSays(ws, "twist it three times");
		await step(ws, { name: "knob_twist" });
		await step(ws, { name: "knob_twist" });
		assert.doesNotMatch(turnBlock(ws), /heard nothing/);
		await step(ws, { name: "knob_twist" });
		const block = turnBlock(ws);
		assert.match(
			block,
			/you, since it: knob_twist → twisted once · knob_twist → twisted once · knob_twist → twisted once; not spoken since/,
		);
		assert.match(block, /! the user has heard nothing for 3 steps/);
	});

	test("reports what the user did by hand", async () => {
		const ws = await workspace();
		await personActs(ws, call("knob_twist"));
		assert.match(turnBlock(ws), /user: knob_twist → twisted once/);
	});
});

describe("wait", () => {
	test("ends the turn", async () => {
		const ws = await workspace();
		const result = await applyAction(ws, call("wait"));
		assert.equal(result.note, "waiting for the user");
		assert.ok(yieldsTurn(ws.data.config.apps, { name: "wait", arguments: {}, note: result.note }));
	});

	test("is refused while the user's last input has not been acted on", async () => {
		const ws = await workspace();
		personSays(ws, "hello?");
		const refused = await applyAction(ws, call("wait"));
		assert.match(refused.note, /^wait failed: the user's last input has not been acted on/);
		assert.ok(!yieldsTurn(ws.data.config.apps, { name: "wait", arguments: {}, note: refused.note }));
		await step(ws, { name: "say", args: { text: "hi" } });
		assert.equal((await applyAction(ws, call("wait"))).note, "waiting for the user");
	});
});

describe("a turn that owes the user a reply", () => {
	test("is held open up to four times when it tries to end with nothing sent, and each next screen says why", async () => {
		const ws = await workspace();
		personSays(ws, "twist it and tell me how it went");
		await step(ws, { name: "knob_twist" });
		for (let hold = 1; hold <= 4; hold += 1) {
			const [refused] = await step(ws, { name: "wait" });
			assert.match(refused ?? "", /^wait failed: the user has heard nothing since their last message — send them/);
			assert.match(turnBlock(ws), /! you tried to end your turn with nothing sent .* `say` is the only thing they see/);
		}
		// The fifth try is the agent's to make.
		const [again] = await step(ws, { name: "wait" });
		assert.equal(again, "waiting for the user");
		assert.doesNotMatch(turnBlock(ws), /you tried to end your turn/);
	});

	test("is not held once it has posted, and a new message owes a new reply", async () => {
		const ws = await workspace();
		personSays(ws, "twist it");
		assert.deepEqual(
			await step(ws, { name: "knob_twist" }, { name: "say", args: { text: "done" } }, { name: "wait" }),
			["twisted once", "said", "waiting for the user"],
		);
		personSays(ws, "and again");
		await step(ws, { name: "knob_twist" });
		const [refused] = await step(ws, { name: "wait" });
		assert.match(refused ?? "", /heard nothing since their last message/);
	});

	test("is not a thing without a conversation", async () => {
		const ws = await workspace();
		await step(ws, { name: "knob_twist" });
		assert.deepEqual(await step(ws, { name: "wait" }), ["waiting for the user"]);
	});
});

describe("a quiet ending, stated", () => {
	test("ends a turn that owes a reply when the person asked for none, quoted, without a hold", async () => {
		const ws = await workspace();
		personSays(ws, "FYI: the staging database is down until 3pm. Nothing for you to do, and no need to reply.");
		// Nothing done, nothing said: an FYI has nothing to act on, and says so.
		const [ended] = await step(ws, { name: "wait", args: { quiet: "no need to reply" } });
		assert.equal(ended, "waiting for the user — they asked for no reply");
		assert.ok(yieldsTurn(ws.data.config.apps, { name: "wait", arguments: {}, note: ended ?? "" }));
		assert.equal(ws.data.held, undefined);
		assert.doesNotMatch(turnBlock(ws), /you tried to end your turn/);
	});

	test("refuses words the person did not write, and says how a quiet ending is stated", async () => {
		const ws = await workspace();
		personSays(ws, "What is the tax rate?");
		const [refused] = await step(ws, { name: "wait", args: { quiet: "no need to reply" } });
		assert.match(refused ?? "", /^wait failed: "no need to reply" is not what the user said since your last post/);
		await step(ws, { name: "knob_twist" });
		const [held] = await step(ws, { name: "wait" });
		assert.match(held ?? "", /heard nothing since their last message/);
		assert.match(turnBlock(ws), /`wait` with `quiet` quoting their words ends the turn/);
	});

	test("is any ending when nothing is owed", async () => {
		const ws = await workspace();
		personSays(ws, "Twist it and tell me how it went.");
		await step(ws, { name: "knob_twist" }, { name: "say", args: { text: "twisted once" } });
		assert.deepEqual(await step(ws, { name: "wait", args: { quiet: "words nobody wrote" } }), ["waiting for the user"]);
	});

	test("never has its wait refused by the repeat guard, nor counted by it", async () => {
		const ws = await workspace();
		personSays(ws, "Twist it and tell me how it went.");
		await step(ws, { name: "knob_twist" });
		// Held, refused, then let: none of it is a repeat.
		for (let n = 0; n < STALL_REFUSE + 2; n += 1) {
			const [note] = await step(ws, { name: "wait" });
			assert.doesNotMatch(note ?? "", /^\[refused\]/);
		}
		assert.notEqual(stall(ws).tool, "wait");
	});
});

describe("a session that can be woken, with no conversation", () => {
	test("is offered `wait`, which names no user to wait for and takes nothing to quote", () => {
		assert.ok(!toolsFor(["knob"]).some((tool) => tool.name === "wait"), "a task handed over once is not");
		const wait = toolsFor(["knob"], true).find((tool) => tool.name === "wait");
		assert.ok(wait, "no wait for a session that can be woken");
		assert.doesNotMatch(wait.description, /user/);
		assert.match(wait.description, /a message or an event arrives/);
		assert.deepEqual((wait.parameters as { properties: object }).properties, {});
	});

	test("ends its turn with `wait` and with a step of no calls, with no reply to account for", async () => {
		const ws = await woken();
		// A person's act is not a message: nothing is owed for it, so nothing refuses the ending.
		await personActs(ws, call("knob_twist"));
		const [ended] = await step(ws, { name: "wait", args: { quiet: "words nobody wrote" } });
		assert.equal(ended, "waiting for what arrives next");
		assert.ok(yieldsTurn(ws.data.config.apps, { name: "wait", arguments: {}, note: ended ?? "" }));
		assert.equal(holdSilentEnd(ws), false, "a step with no calls is not held open");
		assert.equal(ws.data.held, undefined);
	});

	test("is shown a turn window with nobody missing and no `solved`: what arrived, or that nothing did", async () => {
		const ws = await woken();
		const fresh = turnBlock(ws);
		assert.match(fresh, /\nnothing new\n/);
		assert.match(fresh, /call `wait`, or nothing\)/);
		assert.doesNotMatch(fresh, /not here|no message will come|solved|from the user/);
		notify(ws.root, "ci", { subject: "build", line: "build 12 failed on main", urgency: "wake" });
		const knocked = turnBlock(ws);
		assert.match(knocked, /ci: build 12 failed on main/);
		assert.doesNotMatch(knocked, /nothing new\n/, "something did arrive");
	});

	test("is told who it works for and how a turn ends, with nobody missing and no `solved`", () => {
		const prompt = systemPrompt(["knob"], undefined, undefined, true);
		assert.match(prompt, /messages and events arrive in those apps\s+and wake you/);
		assert.match(prompt, /You answer a person in the app their message\s+came from/);
		assert.match(prompt, /call `wait`, or call nothing/);
		assert.match(prompt, /Whatever arrives next starts your next turn/);
		assert.match(prompt, /## turn — where things stand since your last step/);
		assert.doesNotMatch(prompt, /not here|solved|Nobody is reading|Say things as you go|the user/);
	});
});

describe("a session with a conversation", () => {
	test("is shown the same prompt, tools and turn window whether or not it can be woken", async () => {
		assert.equal(systemPrompt(["talk", "knob"], undefined, undefined, true), systemPrompt(["talk", "knob"]));
		assert.deepEqual(toolsFor(["talk", "knob"], true), toolsFor(["talk", "knob"]));
		const ws = await workspace();
		personSays(ws, "hello?");
		const before = turnBlock(ws);
		ws.data.interactive = true;
		assert.equal(turnBlock(ws), before);
		assert.match(
			(await applyAction(ws, call("wait"))).note,
			/^wait failed: the user's last input has not been acted on/,
		);
	});
});
