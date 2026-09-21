/** A program as an app: the declaration read, the windows drawn, the refreshes made.
 *
 * The one thing stood in for is the program itself — core's exec seam — so
 * a whole app runs here: its verbs through the text door, its windows on
 * the screen, the command each remembers.
 *
 *     node --test cli.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace } from "@bottega/core/actions.ts";
import { ctxOf, ExecError, getApp, registerApps, setExec, Type } from "@bottega/core/app.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import { envStore } from "@bottega/core/store.ts";
import type { Workspace } from "@bottega/core/workspace.ts";
import { type CliSpec, cliApp, isCliSpec } from "./index.ts";

const roots: string[] = [];
after(() => {
	setExec(null);
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A made-up program with the shapes the real ones need. */
const spec: CliSpec = {
	name: "vc",
	summary: "a version control program",
	cli: { command: "vc", install: "brew install vc" },
	startup: "status",
	verbs: [
		{ name: "status", description: "The tree.", argv: ["status", "--short"], window: "status" },
		{
			name: "log",
			description: "History.",
			params: { "n?": { description: "How many.", default: "5" } },
			argv: ["log", "-n", "{n}"],
			window: "log",
		},
		{
			name: "show",
			description: "One commit.",
			params: { ref: "A commit." },
			argv: ["show", "{ref}"],
			window: "show {ref}",
		},
		{
			name: "add",
			description: "Stage.",
			params: { paths: "Paths." },
			argv: ["add", "--", "{paths...}"],
			refresh: "status",
		},
		{
			name: "commit",
			description: "Commit.",
			params: { message: "The message.", "author?": "Who." },
			argv: ["commit", "-m", "{message}", "--author={author?}"],
			refresh: ["status", "log"],
		},
		{ name: "version", description: "Which vc.", argv: ["--version"] },
	],
};
registerApps(cliApp(spec));

/** What the stand-in program was asked, in order, and what it answers. */
let calls: string[][] = [];
let answers: Record<string, string | (() => string)> = {};
beforeEach(() => {
	calls = [];
	answers = {};
	setExec(async (argv, { cwd }) => {
		calls.push(argv);
		if (!cwd) throw new Error("no cwd");
		const key = argv.slice(1).join(" ");
		const found = Object.entries(answers).find(([prefix]) => key.startsWith(prefix));
		if (!found) return `ran: ${key}`;
		const value = found[1];
		return typeof value === "function" ? value() : value;
	});
});

async function workspace(apps = ["vc"]): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-cli-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	return bootstrapWorkspace(
		"cli",
		{ provider: "faux", model: "faux", workdir, apps, order: "stable" },
		{
			store: envStore(root),
			cwd: root,
		},
	);
}

/** Through the text door, as an installed app is driven. */
async function say(ws: Workspace, input: string): Promise<string> {
	const result = await applyAction(ws, { type: "toolCall", id: "t", name: "app", arguments: { app: "vc", input } });
	return result.note;
}

const windowsOf = (ws: Workspace) => ws.windows.filter((win) => win.app === "vc").map((win) => win.title);

describe("the declaration", () => {
	test("a verb is its command line with the parameters slotted in", async () => {
		const ws = await workspace();
		calls = [];
		await say(ws, "show HEAD~1");
		assert.deepEqual(calls.at(-1), ["vc", "show", "HEAD~1"]);
	});

	test("an optional parameter takes its default, and an element for an absent one is dropped", async () => {
		const ws = await workspace();
		await say(ws, "log");
		assert.deepEqual(calls.at(-1), ["vc", "log", "-n", "5"]);
		await say(ws, "log n=2");
		assert.deepEqual(calls.at(-1), ["vc", "log", "-n", "2"]);
		calls = [];
		await say(ws, "commit fix the build");
		assert.deepEqual(calls[0], ["vc", "commit", "-m", "fix the build"]);
		calls = [];
		await say(ws, 'commit author="Ann" fix the build');
		assert.deepEqual(calls[0], ["vc", "commit", "-m", "fix the build", "--author=Ann"]);
	});

	test("single quotes hold a value too, and a word nothing takes is passed over", async () => {
		const ws = await workspace();
		calls = [];
		await say(ws, "commit author='Ann Lee' fix the build");
		assert.deepEqual(calls[0], ["vc", "commit", "-m", "fix the build", "--author=Ann Lee"]);
		calls = [];
		await say(ws, "version please");
		assert.deepEqual(calls[0], ["vc", "--version"]);
	});

	test("a splat parameter becomes several arguments", async () => {
		const ws = await workspace();
		calls = [];
		await say(ws, "add src/a.ts src/b.ts");
		assert.deepEqual(calls[0], ["vc", "add", "--", "src/a.ts", "src/b.ts"]);
	});

	test("a manifest is checked for the four things it needs", () => {
		assert.ok(isCliSpec(spec));
		assert.ok(!isCliSpec({ name: "x", cli: { command: "x" } }));
	});
});

describe("the windows", () => {
	test("the startup verb's window is there from the start, drawn by its command", async () => {
		answers = { "status --short": "M src/a.ts" };
		const ws = await workspace();
		assert.deepEqual(windowsOf(ws), ["status"]);
		assert.match(renderWorkspace(ws), /w\d+ vc · status · \$ vc status --short/);
		assert.match(renderWorkspace(ws), /M src\/a\.ts/);
	});

	test("the same title is the same window, redrawn; another title is another window", async () => {
		const ws = await workspace();
		answers = { "show a": "commit a", "show b": "commit b" };
		await say(ws, "show a");
		await say(ws, "show b");
		answers = { "show a": "commit a, again" };
		const note = await say(ws, "show a");
		assert.deepEqual(windowsOf(ws), ["status", "show a", "show b"]);
		assert.match(note, /^show a: 1 line\(s\) — w\d+$/);
		assert.match(renderWorkspace(ws), /commit a, again/);
		assert.doesNotMatch(renderWorkspace(ws), /commit a\n/);
	});

	test("a verb without a window answers with its first line", async () => {
		const ws = await workspace();
		answers = { "--version": "vc 2.0\nbuilt yesterday" };
		assert.equal(await say(ws, "version"), "vc 2.0");
		assert.deepEqual(windowsOf(ws), ["status"]);
	});
});

describe("refreshing", () => {
	test("a verb that changes the world redraws the windows it names, from the command that drew each", async () => {
		let state = "M src/a.ts";
		answers = { "status --short": () => state, "log -n 5": () => (state ? "abc old" : "def new\nabc old") };
		const ws = await workspace();
		await say(ws, "log");
		calls = [];
		state = "";
		await say(ws, "commit done");
		assert.deepEqual(
			calls.map((argv) => argv.slice(1).join(" ")),
			["commit -m done", "status --short", "log -n 5"],
		);
		const screen = renderWorkspace(ws);
		assert.match(screen, /def new/);
		assert.doesNotMatch(screen, /M src\/a\.ts/);
	});

	test("a window named to refresh that is not open is opened by the verb that draws it", async () => {
		const ws = await workspace();
		assert.deepEqual(windowsOf(ws), ["status"]);
		await say(ws, "commit first");
		assert.deepEqual(windowsOf(ws), ["status", "log"]);
	});

	test("refresh redraws every open window of the app", async () => {
		const ws = await workspace();
		await say(ws, "show a");
		calls = [];
		assert.equal(await say(ws, "refresh"), "2 window(s) redrawn");
		assert.deepEqual(
			calls.map((argv) => argv.slice(1).join(" ")),
			["status --short", "show a"],
		);
	});
});

describe("the program", () => {
	test("is fed what a command line should not carry, and an exit that is an answer is not a failure", async () => {
		registerApps(
			cliApp({
				name: "sift",
				summary: "lines that match",
				cli: { command: "grep" },
				verbs: [
					{
						name: "find",
						description: "The lines of a text that hold a word.",
						params: { word: "The word.", text: "The text, however long." },
						argv: ["-n", "{word}"],
						stdin: "{text}",
						ok: [0, 1],
						window: "found {word}",
					},
				],
			}),
		);
		setExec(null);
		const ws = await workspace(["sift"]);
		// What does not fit on a line goes beside it, by name.
		const find = (word: string, text: string) =>
			applyAction(ws, {
				type: "toolCall",
				id: "t",
				name: "app",
				arguments: { app: "sift", input: "find", args: { word, text } },
			});
		// The text never touches the command line: it is what the program reads.
		await find("beta", "alpha\nbeta one\ngamma\nbeta two");
		const win = ws.windows.find((entry) => entry.title === "found beta");
		assert.deepEqual(win?.lines, ["2:beta one", "4:beta two"]);
		assert.deepEqual(win?.state.argv, ["grep", "-n", "beta"]);
		// grep exits 1 for "nothing matched": an answer, drawn as one, where it used to be a failure.
		const none = await find("delta", "alpha\nbeta");
		assert.match(none.note, /found delta: 1 line/);
		// A window remembers what it was fed, so drawing it again asks the same question.
		await applyAction(ws, { type: "toolCall", id: "t", name: "app", arguments: { app: "sift", input: "refresh" } });
		assert.deepEqual(ws.windows.find((entry) => entry.title === "found beta")?.lines, ["2:beta one", "4:beta two"]);
	});

	test("is handed the person's settings in its environment, never on its command line", async () => {
		registerApps(
			cliApp({
				name: "hub",
				summary: "a service behind a key",
				cli: { command: "hub", env: { HUB_TOKEN: "{token}", HUB_HOST: "https://{host}" } },
				config: Type.Object({
					token: Type.String({ title: "Token", description: "The key.", secret: true }),
					host: Type.Optional(Type.String({ title: "Host", description: "Where it is." })),
				}),
				verbs: [{ name: "me", description: "Who the key belongs to.", argv: ["whoami"], window: "me" }],
			}),
		);
		process.env.BOTTEGA_KEY_HUB_TOKEN = "s3cret";
		let seen: { argv: string[]; env: Record<string, string> } | undefined;
		setExec(async (argv, { env }) => {
			seen = { argv, env };
			return "octocat";
		});
		try {
			const ws = await workspace(["hub"]);
			await applyAction(ws, { type: "toolCall", id: "t", name: "app", arguments: { app: "hub", input: "me" } });
		} finally {
			delete process.env.BOTTEGA_KEY_HUB_TOKEN;
		}
		// The setting it has is set; the one it lacks leaves no half-filled variable behind.
		assert.deepEqual(seen, { argv: ["hub", "whoami"], env: { HUB_TOKEN: "s3cret" } });
	});

	test("one that is not installed is named, with how to get it", async () => {
		const ws = await workspace();
		setExec(async () => {
			throw new ExecError("vc is not installed");
		});
		const note = await say(ws, "show a");
		assert.match(note, /vc is not installed — install it: brew install vc/);
	});

	test("one that fails is refused with what it said", async () => {
		const ws = await workspace();
		setExec(async () => {
			throw new ExecError("fatal: not a repository");
		});
		assert.match(await say(ws, "show a"), /fatal: not a repository/);
	});

	test("a live window is drawn again after a step, by the program itself and without holding the process", async () => {
		registerApps(
			cliApp({
				name: "clock",
				summary: "a clock",
				cli: { command: "date" },
				verbs: [{ name: "now", description: "Now.", argv: ["+%s%N"], window: "now", live: true }],
			}),
		);
		let tick = 0;
		const seen: number[] = [];
		setExec(async (_argv, { seconds }) => {
			seen.push(seconds);
			tick += 1;
			return `tick ${tick}`;
		});
		const ws = await workspace(["clock"]);
		await applyAction(ws, { type: "toolCall", id: "t", name: "app", arguments: { app: "clock", input: "now" } });
		const win = ws.windows.find((entry) => entry.app === "clock");
		assert.ok(win);
		assert.equal(win.lines[0], "tick 1");
		// After the step the window asks again — through the same seam as any verb, and on a short leash.
		await getApp("clock").onStep?.(
			win,
			{ step: 1, text: "", thinking: "", actions: [] },
			ctxOf(ws, "agent", getApp("clock")),
		);
		assert.equal(win.lines[0], "tick 2");
		assert.deepEqual(seen, [60, 10]);
	});
});
