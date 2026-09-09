/** channels — a *kind* of app: somebody else's chat service, projected into windows.
 *
 * The premise is the harness's own, applied to something the harness does not
 * own. A window here is not a log of what the agent fetched; it is a **view of a
 * channel**, re-derived from the service whenever it is touched. Reading a
 * channel twice does not produce two windows, and a message posted by anyone —
 * the agent, or a person, while the agent was doing something else — appears
 * because the window is redrawn from the service, not because something was
 * appended to it.
 *
 * That is the whole reason this is an app and not four shell commands. `sh slack
 * ...` would work, and its output would land in a terminal window that is a
 * *transcript* of one fetch: stale the moment it is written, duplicated by the
 * next fetch, and costing tokens for both copies. The projection costs one
 * window per channel, forever.
 *
 * ## It contributes no tools
 *
 * Everything below is reached through the one `app` action — `app(channels,
 * "open #eng")` — the way everything on the machine is reached through `sh`. An
 * app that shipped its own tool schemas could not be installed at runtime,
 * because a tool set that changes underneath a session changes the system
 * prompt, the tool list and every cached prefix behind them. A verb is a string,
 * and a string costs nothing to add.
 *
 * ## The service is not in the workspace
 *
 * Channels, messages and user names are *cached* in window state and are always
 * a snapshot. Nothing here is a record: the record is the service's. So a stale
 * window is a correctness question, not a memory question, and the answer is
 * `refresh` rather than a bigger buffer.
 *
 * ## One of these per service, not one with a switch
 *
 * `channelsApp(backend)` builds an app; `slack` is what you get when you hand it
 * the Slack adapter, and a future `discord` is the same call with a different
 * one. They share every line below and differ only in the four questions the
 * adapter knows how to ask.
 *
 * It was briefly one app called `channels` with `BLIT_CHANNELS_BACKEND` choosing
 * the service, and that was wrong twice over. It made a *second* mechanism for
 * something `--apps` already decides — which capabilities a session has — and
 * because the switch was global it made "Slack and Discord at the same time"
 * impossible to express. Two apps say it by existing. It also put a level of
 * indirection in front of the agent for nothing: the window was titled `slack`
 * while the app answering to it was called `channels`.
 */

import {
	type AppDef,
	appState,
	type RunCtx,
	replaceBuffer,
	result,
	splitVerb,
	stateString,
	type WindowState,
} from "@umwelt/core/app.ts";
import type { Backend, Channel, Message } from "./backend.ts";

/** How much of a channel one window asks for. An app-level policy, not a service's. */
export const PAGE = 50;

/**
 * How far back `find` reaches.
 *
 * It is a filter over history rather than a search API, because the two services
 * this has to serve disagree about whether one exists: the local conversation is
 * a file and can be read whole, Slack's `search.messages` needs a user token
 * this app does not ask for. So `find` reaches as far as history does and says
 * so, which is honest and is already more than the window can show.
 */
const REACH = 500;

/** A window is one of three things, and it says which in its own state. */
type Kind = "list" | "channel" | "thread";

/**
 * Which of the three windows this is. A solo service has no list, so a window
 * of its that never said — one from before windows said — is the conversation.
 */
function kindOf(backend: Backend, win: WindowState): Kind {
	const kind = stateString(win, "kind", backend.solo ? "channel" : "list");
	return kind === "channel" || kind === "thread" ? kind : "list";
}

/* ── the service ──────────────────────────────────────────────────────────── */

/**
 * The app's front door: the channel list.
 *
 * It also holds everything shared between windows — which service, the channel
 * directory, the user map — because that state belongs to the *connection* and
 * not to any one channel. `primary` is what tells the dispatcher this is
 * the window a bare verb addresses, when three channels are also open.
 */
async function home(backend: Backend, ctx: RunCtx): Promise<WindowState> {
	// In a solo service the front door *is* the conversation: there is no list to
	// be the app's other window, so the one window carries both the messages and
	// everything that belongs to the connection.
	const found = ctx.ws.windows.find((win) => win.app === backend.name && win.primary === true);
	return found ?? (await ctx.openWindow(backend.name, ""));
}

function directory(home: WindowState): Channel[] {
	return appState<Channel[]>(home, "channels", () => [], Array.isArray);
}

function names(home: WindowState): Record<string, string> {
	return appState<Record<string, string>>(
		home,
		"users",
		() => ({}),
		(value) => typeof value === "object" && value !== null && !Array.isArray(value),
	);
}

/** Refresh the channel directory from the service. */
async function fetchChannels(backend: Backend, ctx: RunCtx, home: WindowState): Promise<Channel[]> {
	const blocked = backend.check?.(ctx.ws);
	if (blocked) throw new Error(`${backend.name}: ${blocked}`);
	const channels = await backend.channels(ctx.ws);
	home.state.channels = channels;
	return channels;
}

/**
 * The channel the agent named.
 *
 * `#eng`, `eng` and `C0123ABCD` all work: a person types the first, a CLI prints
 * the third, and refusing either would make the agent guess which spelling this
 * app wanted. The directory is fetched once if it has never been.
 */
async function find(backend: Backend, ctx: RunCtx, home: WindowState, named: string): Promise<Channel> {
	const wanted = named.replace(/^#/, "").trim();
	if (!wanted) throw new Error("which channel? — `open #eng`");
	let known = directory(home);
	const match = () => known.find((ch) => ch.name === wanted || ch.id === wanted);
	let found = match();
	if (!found && !known.length) {
		known = await fetchChannels(backend, ctx, home);
		// Fetched for the app's own sake, but the window showing it is on the
		// screen: leaving it saying "(no channels)" when the directory is loaded
		// would be the app knowing something the agent cannot see.
		renderList(backend, ctx, home);
		found = match();
	}
	if (found) return found;
	// An id the directory does not list is still worth trying: a DM, or a channel
	// outside the token's scopes to enumerate but not to read.
	if (/^[A-Z][A-Z0-9]{6,}$/.test(wanted)) return { id: wanted, name: wanted };
	throw new Error(`no channel called '${named}' — \`list\` to see them`);
}

/**
 * Fill in the names a service left as ids, and the mentions inside the text.
 *
 * One fetch of the whole user list, kept on the home window, rather than one
 * lookup per unfamiliar id: a busy channel is thirty ids, and thirty round trips
 * to render one window would make the projection cost more than the transcript
 * it replaces.
 */
async function resolveNames(backend: Backend, ctx: RunCtx, home: WindowState, messages: Message[]): Promise<void> {
	if (!backend.users) return;
	const known = names(home);
	// Whom the service has already declined to name: a deactivated account, a bot
	// outside the directory. Without this the fetch is retried on every render of
	// every window that message appears in, forever, and never succeeds.
	const missing = appState<string[]>(home, "unnamed", () => [], Array.isArray);
	const wanted = [...new Set(messages.map((m) => m.who))].filter((who) => !known[who] && !missing.includes(who));
	if (!wanted.length) return;
	try {
		Object.assign(known, await backend.users(ctx.ws));
	} catch {
		// A token without `users:read` can still read channels, and a window full
		// of user ids is worth more than an error where the messages should be.
	}
	for (const who of wanted) if (!known[who]) missing.push(who);
}

/* ── rendering ────────────────────────────────────────────────────────────── */

/**
 * The channel list, with the ones already on screen marked.
 *
 * The mark is the point. A directory of two hundred names is a phone book; what
 * makes it a *window* is that it says which of them this workspace is currently
 * paying to show, so the agent can see its own footprint and close what it is
 * done with without hunting through window ids.
 */
function renderList(backend: Backend, ctx: RunCtx, home: WindowState): void {
	// Nothing to list, and the window it would overwrite is the conversation.
	if (backend.solo) return;
	const channels = directory(home);
	// No title: the app's name is already the service's, and a bar reading
	// `w1 slack · slack` says it twice.
	home.title = "";
	if (!channels.length) {
		replaceBuffer(home, "(no channels — `list` to fetch them)");
		return;
	}
	const open = openChannels(backend, ctx);
	replaceBuffer(
		home,
		channels
			.map((ch) => {
				const where = open.get(ch.id);
				// The topic belongs to the channel and the window id belongs to this
				// screen, so the name reads first, then what it is for, then where it
				// already is — and a channel that is not open ends after its topic.
				//
				// `not joined` is the exception worth interrupting that order for: it
				// is not a property of the channel but of what this token may do with
				// it, and an agent that reads it here does not spend a call finding out.
				const shut = ch.member === false ? " · not joined" : "";
				return `#${ch.name}${ch.topic ? ` — ${ch.topic}` : ""}${shut}${where ? ` → ${where}` : ""}`;
			})
			.join("\n"),
	);
}

/** `#eng → w7` for every channel this workspace is already showing. */
function openChannels(backend: Backend, ctx: RunCtx): Map<string, string> {
	const open = new Map<string, string>();
	for (const win of ctx.ws.windows) {
		if (win.app === backend.name && kindOf(backend, win) === "channel") open.set(stateString(win, "channel"), win.id);
	}
	return open;
}

function clock(at?: number): string {
	if (!at) return "";
	const when = new Date(at * 1000);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${pad(when.getHours())}:${pad(when.getMinutes())}`;
}

function day(at?: number): string {
	if (!at) return "";
	return new Date(at * 1000).toISOString().slice(0, 10);
}

/**
 * A channel, as lines.
 *
 * `[n]` is the handle a reply needs, and it is a *position in this window*
 * rather than the service's own id — which is a 17-character float that the
 * agent would have to copy exactly, once per message, at a cost of about a
 * hundred tokens a screen. The window keeps the mapping; the agent counts.
 */
export function renderMessages(win: WindowState, messages: Message[], who: Record<string, string>, more = false): void {
	win.state.ids = messages.map((m) => m.ts);
	if (!messages.length) {
		replaceBuffer(win, "(nothing said here yet)");
		return;
	}
	const mention = (text: string) => text.replace(/<@([^>|]+)(?:\|[^>]*)?>/g, (_, id: string) => `@${who[id] ?? id}`);
	const lines: string[] = [];
	let date = "";
	messages.forEach((message, index) => {
		const on = day(message.at);
		if (on && on !== date) {
			date = on;
			lines.push(`── ${on} ──`);
		}
		const name = who[message.who] ?? message.who;
		const thread = message.replies ? ` (${message.replies} ${message.replies === 1 ? "reply" : "replies"})` : "";
		lines.push(`[${index + 1}] ${clock(message.at)} ${name}: ${mention(message.text)}${thread}`);
	});
	// Not a line in the buffer. It was, and the buffer's first line is the first
	// thing a tight budget drops — so the one notice whose whole job is to say
	// "there is more behind this" was reliably the part that fell off. It is
	// chrome: fixed under the title bar, outside the scroll region.
	win.state.more = more;
	replaceBuffer(win, lines.join("\n"));
}

/* ── the windows a verb acts on ───────────────────────────────────────────── */

async function channelWindow(backend: Backend, ctx: RunCtx, channel: Channel): Promise<WindowState> {
	// One conversation, one window, and it is the one that was already there.
	if (backend.solo) {
		const win = await home(backend, ctx);
		win.state.kind = "channel";
		win.state.channel = channel.id;
		// A session from before this format titled the window with the channel's
		// name; a solo service's one window is named by its app alone.
		win.title = "";
		return win;
	}
	const found = ctx.ws.windows.find(
		(win) =>
			win.app === backend.name && kindOf(backend, win) === "channel" && stateString(win, "channel") === channel.id,
	);
	if (found) return found;
	const win = await ctx.openWindow(backend.name, `#${channel.name}`);
	win.state.channel = channel.id;
	return win;
}

async function threadWindow(backend: Backend, ctx: RunCtx, channel: Channel, ts: string): Promise<WindowState> {
	const found = ctx.ws.windows.find(
		(win) =>
			win.app === backend.name &&
			kindOf(backend, win) === "thread" &&
			stateString(win, "channel") === channel.id &&
			stateString(win, "root") === ts,
	);
	if (found) return found;
	const win = await ctx.openWindow(backend.name, `#${channel.name}`);
	win.state.kind = "thread";
	win.state.channel = channel.id;
	win.state.root = ts;
	win.title = `#${channel.name} thread`;
	return win;
}

/**
 * Read a channel, or a thread inside one. Touches no window.
 *
 * Separate from the rendering so that a refused read leaves nothing behind. It
 * was the other way round — open the window, then fill it — and a channel the
 * token could not read left an empty window titled with it, saying "(not read
 * yet)" forever: a window the agent pays for every turn, standing for something
 * it will never be shown. A window is a consequence of a *successful* act.
 */
async function fetchMessages(
	backend: Backend,
	ctx: RunCtx,
	home: WindowState,
	channel: string,
	root?: string,
	limit = PAGE,
): Promise<Message[] & { more?: boolean }> {
	if (root && !backend.replies) throw new Error(`${backend.name} has no threads`);
	// One over the page, so "is there more behind this" is answered rather than
	// guessed. A window that starts in the middle without saying so is
	// indistinguishable, from the agent's side, from a conversation that started
	// there — and it will answer as if the earlier half does not exist.
	const raw = root
		? await (backend.replies as NonNullable<Backend["replies"]>)(ctx.ws, channel, root, limit + 1)
		: await backend.history(ctx.ws, channel, limit + 1);
	const messages = raw.length > limit ? raw.slice(raw.length - limit) : raw;
	await resolveNames(backend, ctx, home, messages);
	return Object.assign(messages, { more: raw.length > limit });
}

/** How many older messages the fetch had to leave behind, as a flag. */
function moreBehind(messages: Message[]): boolean {
	return (messages as Message[] & { more?: boolean }).more === true;
}

/** Re-read one channel or thread window that is already open. */
async function project(backend: Backend, ctx: RunCtx, home: WindowState, win: WindowState): Promise<number> {
	const root = stateString(win, "root");
	const messages = await fetchMessages(backend, ctx, home, stateString(win, "channel"), root || undefined);
	renderMessages(win, messages, names(home), moreBehind(messages));
	win.scroll = 0;
	return messages.length;
}

/**
 * The window already showing a channel — for the verbs that address a message by
 * its position in one. `[3]` means nothing without a screen to count on, so
 * these do not open a window on the way past: they say to open it.
 */
function shown(backend: Backend, ctx: RunCtx, channel: Channel): WindowState {
	if (backend.solo) {
		const only = ctx.ws.windows.find((w) => w.app === backend.name && w.primary === true);
		if (only) return only;
	}
	const win = ctx.ws.windows.find(
		(w) => w.app === backend.name && kindOf(backend, w) === "channel" && stateString(w, "channel") === channel.id,
	);
	if (!win) throw new Error(`#${channel.name} is not open — \`open #${channel.name}\` first, then point at a message`);
	return win;
}

/** The `ts` behind a `[n]` the agent typed. */
function messageAt(win: WindowState, n: string): string {
	const ids = appState<string[]>(win, "ids", () => [], Array.isArray);
	const index = Number(n);
	if (!Number.isInteger(index) || index < 1 || index > ids.length) {
		throw new Error(`no message [${n}] in ${win.id} — it shows [1]..[${ids.length}]`);
	}
	return ids[index - 1] as string;
}

/* ── the app ──────────────────────────────────────────────────────────────── */

/** What the catalog lists under this app, which depends on whether it has channels. */
function verbsFor(backend: Backend): string[] {
	if (backend.solo) {
		return [
			"post <text> — say it to them; this is the only thing they ever see",
			"find <query> — search the conversation; the matches open in a window of their own",
			"refresh — re-read the conversation",
		];
	}
	return [
		"list — fetch the channel list, or refresh it",
		"open <channel> — show a channel's recent messages in a window of its own",
		"join <channel> — become able to read and post in one marked `not joined`",
		"post <channel> <text> — say something in a channel",
		"find <channel> <query> — search a channel; the matches open in a window of their own",
		"thread <channel> <n> — open the thread hanging off message [n]",
		"reply <channel> <n> <text> — say something in that thread",
		"refresh — re-read every channel window you have open",
	];
}

/**
 * Which channel a verb acts on, and what is left of the line.
 *
 * The one place the two shapes differ. A solo service has nothing to name, so
 * the whole line is the message — and that matters more than it looks: speaking
 * to the person is the most frequent thing the agent does all session, and
 * making it type a channel name it has no choice about would be a tax on every
 * turn plus a new way to fail.
 */
async function target(
	backend: Backend,
	ctx: RunCtx,
	home: WindowState,
	rest: string,
): Promise<{ channel: Channel; rest: string }> {
	if (backend.solo) {
		const only = (await fetchChannels(backend, ctx, home))[0];
		if (!only) throw new Error(`${backend.name} has no conversation`);
		return { channel: only, rest };
	}
	const { verb: named, rest: tail } = splitVerb(rest);
	return { channel: await find(backend, ctx, home, named), rest: tail };
}

export function channelsApp(backend: Backend): AppDef {
	return {
		name: backend.name,
		label: backend.label,
		about: backend.about,
		// The second half is about *channels*, so a service that has none does not get
		// it. It read "one window lists them, one per channel you open" above a chat
		// with exactly one conversation in it, which is the catalog describing a
		// screen the agent will never see.
		summary: backend.solo
			? backend.description
			: `${backend.description}. One window lists them, one per channel you open, each a live view rather ` +
				"than a copy of what you last fetched",
		// Interactive for the same reason the conversation is: how often a channel
		// changes is a fact about whether anyone is talking, not about the app.
		defaults: {
			budget: backend.defaults?.budget ?? 700,
			anchor: "bottom",
			// Interactive for the same reason the conversation is: how often a channel
			// changes is a fact about whether anyone is talking, not about the app.
			volatile: "interactive",
			minContent: backend.defaults?.minContent ?? 200,
			...(backend.defaults?.locked ? { locked: true } : {}),
			...(backend.defaults?.maxContent ? { maxContent: backend.defaults.maxContent } : {}),
		},
		verbs: verbsFor(backend),

		open(arg, win) {
			const named = arg.trim();
			if (backend.solo) {
				// Both windows at once: the messages, and everything belonging to the
				// connection that a list window would otherwise have held.
				win.state.kind = "channel";
				win.primary = true;
				win.anchor = "bottom";
				win.title = "";
				replaceBuffer(win, "(nothing said yet)");
				return;
			}
			if (!named) {
				// The home window. Anchored to the top: a channel list is read from the
				// top and does not grow at the bottom the way a conversation does.
				win.state.kind = "list";
				win.primary = true;
				win.anchor = "top";
				win.weight = 250;
				win.title = "";
				replaceBuffer(win, "(no channels — `list` to fetch them)");
				return;
			}
			win.state.kind = "channel";
			win.state.name = named.replace(/^#/, "");
			win.title = `#${named.replace(/^#/, "")}`;
			replaceBuffer(win, "(not read yet)");
		},

		/**
		 * That the window starts in the middle, where it does.
		 *
		 * It has to be said, and it has to be said *here*: from the agent's side a
		 * conversation shown from its middle is indistinguishable from one that began
		 * there, and it will answer as though the earlier half does not exist.
		 */
		chrome(win) {
			return win.state.more === true ? ["⋯ earlier messages before [1] — `find` reaches them"] : [];
		},

		/**
		 * No count of messages. What a conversation window is about is what was
		 * said, and how many things were said is not a fact the agent acts on: it
		 * reads the lines, and the `[n]` handles, the clip marks and the chrome
		 * already say whether there is more above or below than it can see. A
		 * total in the title bar also changed on every message, which is a title
		 * bar in front of its own content twitching for nothing.
		 */
		status(win) {
			const kind = kindOf(backend, win);
			if (kind === "list") return `${appState<Channel[]>(win, "channels", () => [], Array.isArray).length} channels`;
			if (kind === "thread") return "thread";
			return "";
		},

		collapsed(win) {
			const kind = kindOf(backend, win);
			const back = `\`focus ${win.id}\` to bring it back`;
			if (kind === "list") return `the channel list — no room to show it; ${back}`;
			const what = backend.solo ? "the conversation" : win.title;
			return `${what} — no room to show it; ${back}`;
		},

		async input(text, ctx) {
			const { verb, rest } = splitVerb(text);
			const at = await home(backend, ctx);

			switch (verb) {
				case "": {
					throw new Error(
						`say what to do: ${verbsFor(backend)
							.map((line) => line.split(" ")[0])
							.join(", ")}`,
					);
				}

				case "list": {
					const channels = await fetchChannels(backend, ctx, at);
					renderList(backend, ctx, at);
					ctx.ws.focus(at.id);
					return `${channels.length} channel(s) in ${at.id}`;
				}

				case "open": {
					const channel = await find(backend, ctx, at, rest);
					// Read first. Nothing is opened for a channel that refuses to be read.
					const messages = await fetchMessages(backend, ctx, at, channel.id);
					const win = await channelWindow(backend, ctx, channel);
					renderMessages(win, messages, names(at), moreBehind(messages));
					win.scroll = 0;
					renderList(backend, ctx, at);
					ctx.ws.focus(win.id);
					return `#${channel.name}: ${messages.length} message(s) in ${win.id}`;
				}

				case "join": {
					const channel = await find(backend, ctx, at, rest);
					if (!backend.join) throw new Error(`${backend.name} has no way to join a channel by itself`);
					await backend.join(ctx.ws, channel.id);
					// The directory holds `member`, and it just changed.
					await fetchChannels(backend, ctx, at);
					renderList(backend, ctx, at);
					return `joined #${channel.name} — \`open #${channel.name}\` to read it`;
				}

				case "post": {
					const { channel, rest: message } = await target(backend, ctx, at, rest);
					if (!message.trim()) {
						throw new Error(
							backend.solo ? "post takes what to say" : 'post takes a channel and what to say — `post #eng "on it"`',
						);
					}
					await backend.post(ctx.ws, channel.id, message);
					// Read it back rather than appending it. What the service accepted is
					// the truth — it may have rewritten the text, and it certainly assigned
					// the id a reply will need.
					const win = await channelWindow(backend, ctx, channel);
					await project(backend, ctx, at, win);
					ctx.ws.focus(win.id);
					const where = backend.solo ? "sent" : `sent to #${channel.name}`;
					return `${where} (${message.length} chars) — ${win.id}`;
				}

				case "find": {
					const { channel, rest: query } = await target(backend, ctx, at, rest);
					const wanted = query.trim().toLowerCase();
					if (!wanted) throw new Error("find takes something to look for");
					const deep = await fetchMessages(backend, ctx, at, channel.id, undefined, REACH);
					const hits = deep.filter((message) => message.text.toLowerCase().includes(wanted));
					const label = backend.solo ? `${backend.name} "${query.trim()}"` : `#${channel.name} "${query.trim()}"`;
					// A window of its own, so the conversation stays where it was.
					// Filtering it in place would hide the last thing anyone said, which is
					// usually the part being answered.
					const win = await result(ctx, backend.name, label, `find:${channel.id}:${wanted}`);
					renderMessages(win, hits, names(at));
					if (!hits.length) replaceBuffer(win, `(nothing in the last ${deep.length} messages matches ${label})`);
					win.scroll = 0;
					ctx.ws.focus(win.id);
					return `${hits.length} of the last ${deep.length} message(s) match ${label} — in ${win.id}`;
				}

				case "thread": {
					const { verb: named, rest: which } = splitVerb(rest);
					const channel = await find(backend, ctx, at, named);
					const ts = messageAt(shown(backend, ctx, channel), which.trim());
					const messages = await fetchMessages(backend, ctx, at, channel.id, ts);
					const win = await threadWindow(backend, ctx, channel, ts);
					renderMessages(win, messages, names(at), moreBehind(messages));
					win.scroll = 0;
					ctx.ws.focus(win.id);
					return `#${channel.name} thread: ${messages.length} message(s) in ${win.id}`;
				}

				case "reply": {
					const { verb: named, rest: tail } = splitVerb(rest);
					const { verb: which, rest: message } = splitVerb(tail);
					if (!message.trim()) throw new Error("reply takes a channel, a message number and what to say");
					const channel = await find(backend, ctx, at, named);
					const ts = messageAt(shown(backend, ctx, channel), which.trim());
					await backend.post(ctx.ws, channel.id, message, ts);
					const win = await threadWindow(backend, ctx, channel, ts);
					const count = await project(backend, ctx, at, win);
					// The channel changed too: the message this hangs off now carries one
					// more reply, and its window is still showing the count from before.
					// A projection that refreshes only what the verb was aimed at leaves a
					// number on screen that is quietly wrong, which is worse than stale —
					// nothing about it looks stale.
					await project(backend, ctx, at, shown(backend, ctx, channel));
					ctx.ws.focus(win.id);
					return `replied in #${channel.name} [${which}] — ${count} message(s) in ${win.id}`;
				}

				case "refresh": {
					const open = ctx.ws.windows.filter((win) => win.app === backend.name && kindOf(backend, win) !== "list");
					let total = 0;
					for (const win of open) total += await project(backend, ctx, at, win);
					if (directory(at).length) {
						await fetchChannels(backend, ctx, at);
						renderList(backend, ctx, at);
					}
					return open.length
						? `re-read ${open.length} window(s), ${total} message(s)`
						: "nothing open to re-read — `open #channel`";
				}

				default:
					throw new Error(
						`${backend.name} has no verb '${verb}' — ${verbsFor(backend)
							.map((line) => line.split(" ")[0])
							.join(", ")}`,
					);
			}
		},
	};
}
