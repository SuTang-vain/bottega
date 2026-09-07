/** Slack, as an argv builder and a JSON reader.
 *
 * The transport is `curl` against Slack's Web API, and that is a deliberate
 * choice rather than a stopgap. "The Slack CLI" is not one program — the
 * official `slack` is for building and deploying Slack *apps* and cannot read a
 * channel, and the community wrappers disagree with each other about argv, about
 * flags and about what they print. What none of them disagree about is the API
 * underneath: `conversations.list`, `conversations.history`, `chat.postMessage`
 * and `conversations.replies` have returned the same JSON for years, and every
 * wrapper is a thin coat of paint over exactly those four calls.
 *
 * So the *parsers* below are written against the thing that is stable, and the
 * four argv builders are the thing that is not. Pointing this adapter at a
 * wrapper you already have installed means editing those four functions and
 * nothing else — which is the same amount of work a from-scratch adapter for
 * that wrapper would have been, minus the parsers.
 *
 * Auth is `SLACK_BOT_TOKEN`, or `SLACK_TOKEN`. It is read at call time, never
 * stored in the workspace, and never rendered: a token in `win.state` would be
 * written to `workspace.json` and then shown on screen in the next `read` of it.
 *
 * Messages go out as whatever app the token belongs to, and there is no way to
 * say otherwise. `chat.postMessage` will take a `username` and an `icon_url` and
 * this adapter used to pass them, which bought a name on the message and nothing
 * behind it: click the name and Slack shows the *app*, because there is one app
 * and it has one profile. A second identity that is only a label is a worse
 * version of a second app, and a second app is a thing Slack will give you. So
 * the identity is the app's, one app per agent, and `chat:write.customize` is a
 * scope this no longer asks for.
 */

import { accountFor, tokenOf, tokenVar } from "@umwelt/channels/accounts.ts";
import { type Backend, BackendError, type Channel, type Message, run } from "@umwelt/channels/backend.ts";
import type { Workspace } from "@umwelt/core/app.ts";

/**
 * Where the calls go.
 *
 * Overridable so the whole stack — the argv, the spawn, `curl` itself, the query
 * string surviving a shell-less exec — can be run against a stand-in that speaks
 * Slack's JSON. Stubbing `run()` tests the adapter's *intent*; only this tests
 * whether `curl` accepts what the adapter actually builds, and that is where the
 * bugs in a thing like this live. It doubles as the knob for a proxy.
 *
 * Read at call time, like the token, and for a sharper reason than symmetry: as
 * a module-level `const` it was evaluated at import, so a test that set it in
 * `before()` was too late and every call went to the real slack.com. A knob that
 * is silently ignored is worse than no knob — this one sent live requests to a
 * third party from a unit test.
 */
function api(): string {
	return process.env.SLACK_API_BASE ?? "https://slack.com/api";
}

/** How many messages one window's worth of history asks for. */
export const PAGE = 50;

/**
 * The token this session speaks with.
 *
 * Named by the workspace config and looked up where every other credential
 * lives, so a desktop holding four conversations can point them at four Slack
 * apps — which a process-wide variable cannot express, and which is the whole
 * reason identity belongs to the session rather than to the environment.
 *
 * Unnamed falls back to Slack's own conventional variables, because that is what
 * a shell already has and what one CLI run wants.
 */
function token(at: Workspace): string {
	const named = accountFor(at, "slack");
	if (named) return tokenOf(at.store, named) ?? "";
	return process.env.SLACK_BOT_TOKEN ?? process.env.SLACK_TOKEN ?? "";
}

/** What to set, said in full, because the agent cannot guess a variable name. */
function wants(at: Workspace): string {
	const named = accountFor(at, "slack");
	return named ? tokenVar(named) : "SLACK_BOT_TOKEN (or SLACK_TOKEN)";
}

/**
 * One call: the argv to spawn, and what to feed it on stdin.
 *
 * The token goes on stdin, never on the command line. Anything in argv is
 * readable by every process of the same user for as long as curl runs, and a
 * bearer token is the whole permission model; `-H @-` has curl read the header
 * from stdin instead, so the secret never leaves this process except down a pipe.
 */
interface Call {
	argv: string[];
	input: string;
}

function call({ argv, input }: Call): Promise<string> {
	return run(argv, undefined, input);
}

function authorization(at: Workspace): string {
	return `Authorization: Bearer ${token(at)}`;
}

function get(at: Workspace, method: string, params: Record<string, string>): Call {
	const query = new URLSearchParams(params).toString();
	return { argv: ["curl", "-sS", "-H", "@-", `${api()}/${method}?${query}`], input: authorization(at) };
}

function send(at: Workspace, method: string, body: Record<string, unknown>): Call {
	return {
		argv: [
			"curl",
			"-sS",
			"-X",
			"POST",
			"-H",
			"@-",
			"-H",
			"Content-Type: application/json; charset=utf-8",
			// One argument, whatever is in it. This is why the contract is argv.
			"-d",
			JSON.stringify(body),
			`${api()}/${method}`,
		],
		input: authorization(at),
	};
}

/**
 * Slack answers `200 OK` with `{"ok": false}` and says why in a field, so the
 * exit code is not the news — `curl` succeeded, the call did not.
 */
function body(stdout: string, what: string): Record<string, any> {
	// Nothing at all is a transport failure, and saying "not JSON" about it sends
	// whoever reads it to look at a parser when the problem is a socket. `curl`
	// does not make this obvious: it exits 0 on an HTTP 500 and — behind some
	// proxies — on a refused connection too, so a non-zero exit cannot be relied
	// on to have caught this first.
	if (!stdout.trim()) throw new BackendError(`slack ${what}: no answer from ${api()} — is it reachable?`);
	let json: Record<string, any>;
	try {
		json = JSON.parse(stdout);
	} catch {
		// An HTML error page: a proxy, a login wall, or an HTTP error curl passed
		// through. The first line of it is usually the whole diagnosis.
		throw new BackendError(`slack ${what}: not JSON — ${stdout.trim().slice(0, 120)}`);
	}
	if (json.ok === false) throw new BackendError(`slack ${what}: ${explain(String(json.error ?? "refused"), json)}`);
	return json;
}

/**
 * Slack's error code, turned into something that says what to do about it.
 *
 * The code alone is a fact about Slack's implementation; the agent needs a fact
 * about *its* situation. `not_in_channel` in particular is not a failure at all
 * — it is the permission model working, and the answer is one line in Slack —
 * but an agent shown two words of snake_case has no way to know that and will
 * either give up or retry the identical call.
 */
function explain(code: string, json: Record<string, any>): string {
	switch (code) {
		case "not_in_channel":
			// The permission model working, not a failure — and for a public channel
			// the holder of this token can lift it itself.
			return "not_in_channel — join it first (`join #name`); a private channel has to invite you instead";
		case "channel_not_found":
			return "channel_not_found — no such channel, or this token is not allowed to see it";
		case "missing_scope":
			return (
				`missing_scope — this token needs ${json.needed ?? "a scope it does not have"}` +
				`${json.provided ? ` (it has: ${json.provided})` : ""}; add it under OAuth & Permissions and reinstall`
			);
		case "invalid_auth":
		case "token_revoked":
		case "account_inactive":
			return `${code} — the token is not usable; check SLACK_TOKEN / SLACK_BOT_TOKEN`;
		case "ratelimited":
			return "ratelimited — Slack is asking for fewer calls; wait before refreshing again";
		default:
			return code;
	}
}

/**
 * Slack's own markup, undone as far as it can be undone here.
 *
 * `<url|label>` becomes the label, `<url>` the url, and the three escapes come
 * back. Mentions are left as `<@U123>` on purpose: the app holds the user map,
 * so it is the app that can turn one into a name.
 */
function unmark(text: string): string {
	return text
		.replace(/<(https?:\/\/[^>|]+)\|([^>]+)>/g, "$2")
		.replace(/<(https?:\/\/[^>|]+)>/g, "$1")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&");
}

/** Slack lists channels this token may not read, and says which in the same answer. */
function readChannels(stdout: string): Channel[] {
	const json = body(stdout, "conversations.list");
	const channels: Channel[] = [];
	for (const raw of json.channels ?? []) {
		channels.push({
			id: String(raw.id),
			name: String(raw.name ?? raw.id),
			...(raw.topic?.value ? { topic: unmark(String(raw.topic.value)) } : {}),
			member: raw.is_member === true,
		});
	}
	return channels.sort((a, b) => a.name.localeCompare(b.name));
}

function readMessages(stdout: string, what: string): Message[] {
	const json = body(stdout, what);
	const messages: Message[] = [];
	for (const raw of json.messages ?? []) {
		// Joins, leaves, pins and channel renames are `message` too, with a
		// `subtype`. They are noise in a window that costs tokens.
		if (raw.subtype && raw.subtype !== "bot_message" && raw.subtype !== "thread_broadcast") continue;
		const ts = String(raw.ts);
		messages.push({
			ts,
			// `username` first, and not as a fallback. A message sent under a
			// costume carries the costume and *no* `user` field, so either order
			// happens to work today — but the window's promise is to show what a
			// person in that channel sees, and what they see is the name on the
			// message. Reading the identity behind it would make the projection
			// quietly disagree with Slack the day Slack sends both.
			who: String(raw.username ?? raw.user ?? raw.bot_id ?? "?"),
			text: unmark(String(raw.text ?? "")),
			at: Number(ts.split(".")[0]) || undefined,
			...(raw.reply_count ? { replies: Number(raw.reply_count) } : {}),
			...(raw.thread_ts && raw.thread_ts !== ts ? { thread: String(raw.thread_ts) } : {}),
		});
	}
	// `history` comes back newest first and `replies` oldest first. Sorting on
	// the id rather than trusting either means one renderer for both, and one
	// less thing to be wrong about when a third call is added.
	return messages.sort((a, b) => Number(a.ts) - Number(b.ts));
}

export const slackBackend: Backend = {
	name: "slack",
	label: "Slack",
	about: "The channels and threads of a Slack workspace, as an account of its own.",
	description: "the team's chat: public and private channels, and the threads under them",

	check(at) {
		if (!token(at)) return `no ${wants(at)} in the environment`;
		return undefined;
	},

	async channels(at) {
		return readChannels(
			await call(
				get(at, "conversations.list", {
					limit: "200",
					exclude_archived: "true",
					types: "public_channel,private_channel",
				}),
			),
		);
	},

	async history(at, channel, limit) {
		return readMessages(
			await call(get(at, "conversations.history", { channel, limit: String(limit) })),
			"conversations.history",
		);
	},

	async replies(at, channel, root, limit) {
		return readMessages(
			await call(get(at, "conversations.replies", { channel, ts: root, limit: String(limit) })),
			"conversations.replies",
		);
	},

	async post(at, channel, text, thread) {
		// Read, not discarded: Slack answers a refusal with `{"ok": false}` and a
		// 200 beside it, so `body` throwing is the only thing between a message
		// that never left and an agent that believes it has spoken.
		body(
			await call(send(at, "chat.postMessage", { channel, text, ...(thread ? { thread_ts: thread } : {}) })),
			"chat.postMessage",
		);
	},

	async join(at, channel) {
		body(await call(send(at, "conversations.join", { channel })), "conversations.join");
	},

	async users(at) {
		const json = body(await call(get(at, "users.list", { limit: "500" })), "users.list");
		const names: Record<string, string> = {};
		for (const raw of json.members ?? []) {
			const name = raw.profile?.display_name || raw.profile?.real_name || raw.real_name || raw.name;
			if (raw.id && name) names[String(raw.id)] = String(name);
		}
		return names;
	},
};
