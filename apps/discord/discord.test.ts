/** The Discord app, driven without a network: the adapter's argv and its reading of Discord's JSON.
 *
 * Everything above the adapter — the verbs, the windows, the rendering — is
 * the channels app's and is tested with Slack's; what is Discord's own is
 * the shape of each call and each answer, and the one difference in kind:
 * a reply references a message instead of naming a thread.
 *
 *     node --test discord.test.ts
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { applyAction, bootstrapWorkspace } from "@bottega/core/actions.ts";
import { registerApps, setExec } from "@bottega/core/app.ts";
import { renderWorkspace } from "@bottega/core/render.ts";
import { envStore } from "@bottega/core/store.ts";
import type { Workspace } from "@bottega/core/workspace.ts";
import { discordBackend } from "./api.ts";
import { discord } from "./index.ts";

process.env.BOTTEGA_KEY_DISCORD_TOKEN = "bot-test";
process.env.BOTTEGA_DISCORD_GUILD = "g1";
registerApps(discord);

const roots: string[] = [];
after(() => {
	setExec(null);
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** The stand-in service: what curl was asked, and Discord-shaped answers. */
let asked: { url: string; method: string; body?: unknown; header: string }[] = [];
const posted: string[] = [];
beforeEach(() => {
	asked = [];
	setExec(async (argv, { input }) => {
		const url = argv.at(-1) ?? "";
		const method = argv.includes("-X") ? (argv[argv.indexOf("-X") + 1] ?? "GET") : "GET";
		const body = argv.includes("-d") ? JSON.parse(argv[argv.indexOf("-d") + 1] ?? "{}") : undefined;
		asked.push({ url, method, body, header: input });
		if (url.endsWith("/users/@me")) return JSON.stringify({ username: "bottega-bot" });
		if (url.endsWith("/guilds/g1")) return JSON.stringify({ name: "Studio" });
		if (url.endsWith("/guilds/g1/channels"))
			return JSON.stringify([
				{ id: "c2", name: "random", type: 0, position: 2 },
				{ id: "v1", name: "voice", type: 2, position: 0 },
				{ id: "c1", name: "eng", type: 0, topic: "the work", position: 1 },
			]);
		if (url.includes("/channels/c1/messages") && method === "GET")
			return JSON.stringify([
				{ id: "m2", content: "second", timestamp: "2026-09-13T10:01:00Z", author: { id: "u1", username: "ann" } },
				{
					id: "m1",
					content: "first",
					timestamp: "2026-09-13T10:00:00Z",
					author: { id: "u2", username: "bob", global_name: "Bob" },
				},
			]);
		if (url.includes("/channels/c1/messages") && method === "POST") {
			posted.push(String((body as { content: string }).content));
			return JSON.stringify({
				id: "m3",
				content: (body as { content: string }).content,
				timestamp: "2026-09-13T10:02:00Z",
				author: { id: "b", username: "bottega-bot" },
			});
		}
		if (url.includes("/channels/c9/messages")) return JSON.stringify({ message: "Missing Access", code: 50001 });
		return JSON.stringify({ message: "Unknown", code: 0 });
	});
});

async function workspace(): Promise<Workspace> {
	const root = mkdtempSync(join(tmpdir(), "bottega-discord-"));
	roots.push(root);
	const workdir = join(root, "project");
	mkdirSync(workdir, { recursive: true });
	return bootstrapWorkspace(
		"d",
		{ provider: "faux", model: "faux", workdir, apps: ["discord"], order: "stable" },
		{
			store: envStore(root),
			cwd: root,
		},
	);
}

const say = async (ws: Workspace, input: string) =>
	(await applyAction(ws, { type: "toolCall", id: "t", name: "app", arguments: { app: "discord", input } })).note;

describe("the adapter", () => {
	test("lists the server's text channels in their order, with the token on stdin and never on the line", async () => {
		const ws = await workspace();
		await say(ws, "list");
		const call = asked.find((entry) => entry.url.endsWith("/guilds/g1/channels"));
		assert.ok(call);
		assert.equal(call.header, "Authorization: Bot bot-test");
		assert.ok(!JSON.stringify(asked.map((entry) => entry.url)).includes("bot-test"));
		const screen = renderWorkspace(ws);
		assert.ok(screen.indexOf("#eng") < screen.indexOf("#random"), "in the server's order");
		assert.doesNotMatch(screen, /voice/);
	});

	test("reads a channel oldest first, naming people by their display name", async () => {
		const ws = await workspace();
		await say(ws, "list");
		await say(ws, "open eng");
		const screen = renderWorkspace(ws);
		assert.ok(screen.indexOf("first") < screen.indexOf("second"));
		assert.match(screen, /Bob/);
		assert.match(screen, /ann/);
	});

	test("a post is read back from the channel rather than assumed", async () => {
		const ws = await workspace();
		await say(ws, "list");
		await say(ws, "open eng");
		asked = [];
		await say(ws, "post eng hello there");
		const post = asked.find((entry) => entry.method === "POST");
		assert.deepEqual(post?.body, { content: "hello there" });
		assert.ok(
			asked.some((entry) => entry.method === "GET" && entry.url.includes("/channels/c1/messages")),
			"read back",
		);
		assert.equal(posted.at(-1), "hello there");
	});

	test("a reply references the message it answers", async () => {
		const ws = await workspace();
		await say(ws, "list");
		await say(ws, "open eng");
		asked = [];
		await say(ws, "reply eng 1 on it");
		const post = asked.find((entry) => entry.method === "POST");
		assert.deepEqual(post?.body, { content: "on it", message_reference: { message_id: "m1" } });
	});

	test("a refusal in the body is a refusal, whatever the exit", async () => {
		const ctx = { config: { token: "bot-test", guild: "g1" } } as never;
		await assert.rejects(discordBackend.history(ctx, "c9", 10), /Missing Access/);
	});

	test("verify says who the bot is and where", async () => {
		assert.equal(await discordBackend.verify?.({ token: "bot-test", guild: "g1" }), "bot bottega-bot in Studio");
	});
});
