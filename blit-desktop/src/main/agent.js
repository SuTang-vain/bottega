/** One live session: blit's `Presenter`, with an IPC channel where a terminal was.
 *
 * `Session` already takes a `Presenter` — `turn`, `action`, `note`, `show`,
 * `busy`, `reset` — and the TUI is one implementation of it. This is another:
 * every callback becomes an event, and after each of them the workspace is
 * snapshotted and sent to the page. There is no second model of the agent's
 * state anywhere in this app; there is one workspace, and the page is a view of
 * it, exactly as the prompt is.
 */

import { resolve } from "node:path";
import { loadEnv } from "../../../blit/src/env.ts";
import { systemPrompt } from "../../../blit/src/prompt.ts";
import { renderWorkspace } from "../../../blit/src/render.ts";
import { Session } from "../../../blit/src/session.ts";
import { Workspace } from "../../../blit/src/workspace.ts";
import { snapshot } from "./snapshot.js";
import { createWorkspace, screenFor } from "./workspaces.js";

/**
 * One open session, and the socket the page is on the other end of.
 *
 * Every presenter callback ends in `emit()`, which is throttled to a frame:
 * a step can produce a dozen actions at once and each of them changes the
 * workspace, but nobody needs to see twelve repaints.
 */
export class Agent {
	constructor(ws, notify) {
		this.ws = ws;
		this.workdir = ws.data.config.workdir;
		// Stable for the life of this chat, even across `/new`, because it is what
		// the rail is holding on to.
		this.key = Agent.keyFor(this.workdir, ws.name);
		this.notify = notify;
		this.busyText = null;
		this.feed = [];
		this.doc = null;
		this.pending = null;
		/** Monotonic, because the feed is trimmed and an index is not an identity. */
		this.said = 0;
		/** The step the spend figures were read at, so a repaint does not re-read. */
		this.spentAt = -1;
		this.spent = null;
		/** Cached `frames.jsonl`, keyed by session name and step so a scrub is not a re-parse. */
		this.framedAt = -1;
		this.framedName = null;
		this.framed = [];

		const view = {
			turn: () => this.emit(),
			action: (entry) => {
				this.feed.push({ kind: "action", id: `a${(this.said += 1)}`, tool: entry.tool, args: entry.args, note: entry.note });
				if (this.feed.length > 300) this.feed.splice(0, this.feed.length - 300);
				this.emit();
			},
			// An aside belongs where it happened, not at the end of the conversation:
			// "the agent stopped without saying anything" is about the exchange it
			// interrupted, and a later message must not push it down. `after` is how
			// many turns had been said when it was said, which is the only position
			// it has and enough to sort by.
			note: (text) => {
				if (this.replaying) return;
				this.feed.push({
					kind: "note",
					id: `n${(this.said += 1)}`,
					note: text,
					after: this.saidCount(),
				});
				this.emit();
			},
			show: (doc) => {
				this.doc = { kind: doc.kind, title: doc.title, body: strip(doc.body) };
				this.emit();
			},
			busy: (what) => {
				this.busyText = what;
				this.emit();
			},
			reset: (fresh) => {
				this.ws = fresh;
				this.feed = [];
				this.emit();
			},
		};
		// Verbose, because the page has somewhere to put actions that a transcript
		// does not: they are the live ticker, not the reply.
		this.session = new Session(ws, view, { maxSteps: 30, verbose: true, resumed: true });

		// `resumed` primes the session's counters so a reopened chat does not
		// re-announce its whole history — but it also makes `replay()` say
		// "⋯ N earlier message(s)", which is true of a terminal that can only put
		// the tail back and false here, where the page draws the whole
		// conversation from the window. `run()` calls `replay()` synchronously
		// before its first await, so this flag covers exactly that.
		this.replaying = true;
		this.running = this.session.run();
		this.replaying = false;
	}

	/**
	 * How many turns have been said, read straight off the chat window's state.
	 *
	 * Not through the app's own `conversation()` accessor, which would mean
	 * importing `apps/chat.ts` — and `apps/chat.ts` and `apps/index.ts` import
	 * each other, so entering blit's module graph from that side initialises the
	 * app registry with a `chat` that does not exist yet. The array is plain data;
	 * counting it needs no accessor.
	 */
	saidCount() {
		const chat = this.session.ws.windows.find((win) => win.app === "chat");
		return Array.isArray(chat?.state.turns) ? chat.state.turns.length : 0;
	}

	static keyFor(workdir, id) {
		return `${resolve(workdir)}::${id}`;
	}

	static async open({ workdir, session, choice }) {
		const dir = resolve(workdir);
		loadEnv(dir);
		const ws = session ? Workspace.open(session, dir) : await createWorkspace(dir, choice);
		return ws;
	}

	submit(text) {
		this.session.submit(text);
		this.emit();
	}

	interrupt() {
		return this.session.interrupt();
	}

	/**
	 * Change what this chat is talking to, and how much screen it gets.
	 *
	 * Nothing has to be rebuilt: the workspace holds the apps and the screen is
	 * drawn from them each turn, so a new budget is a different projection of the
	 * same state and a new model simply answers the next one.
	 */
	configure(patch) {
		const config = this.session.ws.data.config;
		if (patch.provider) config.provider = patch.provider;
		if ("model" in patch) config.model = patch.model || null;
		if ("thinking" in patch) config.thinking = patch.thinking && patch.thinking !== "off" ? patch.thinking : null;
		if (patch.contextBudget) config.contextBudget = patch.contextBudget;
		this.session.ws.data.viewport.budget = screenFor(config);
		this.session.ws.save();
		this.emit();
		return { ok: true };
	}

	/**
	 * One step as the API saw it: the prompt that went in, and what came back.
	 *
	 * `step` picks a completed frame. Omitted, this is the live workspace — the
	 * next prompt, which has no output yet.
	 */
	inspect(step) {
		const frames = this.cachedFrames();
		const { apps, instructions } = this.session.ws.data.config;
		const system = systemPrompt(apps, instructions ?? undefined);
		const steps = frames.map((frame) => frame.step);
		const pending = Boolean(this.busyText);
		if (step == null) {
			return {
				system,
				steps,
				step: null,
				live: true,
				pending,
				screen: renderWorkspace(this.session.ws),
				output: null,
				windows: null,
				screenView: null,
			};
		}
		const chosen = frames.find((frame) => frame.step === step);
		if (!chosen) return null;
		const used = (chosen.windows ?? []).reduce((sum, win) => sum + (win.onScreen ? win.cost : 0), 0);
		return {
			system,
			steps,
			step: chosen.step,
			live: false,
			pending,
			screen: screenFromFrame(chosen),
			output: outputOf(chosen),
			windows: windowsFromFrame(chosen),
			screenView: { budget: chosen.viewport?.budget ?? this.session.ws.data.viewport.budget, used },
		};
	}

	cachedFrames() {
		const ws = this.session.ws;
		if (this.framedAt === ws.data.step && this.framedName === ws.name) return this.framed;
		this.framedAt = ws.data.step;
		this.framedName = ws.name;
		this.framed = ws.frames();
		return this.framed;
	}

	dismissDoc() {
		this.doc = null;
	}

	async leave() {
		this.session.leave();
		await this.running.catch(() => {});
	}

	/**
	 * What this chat has spent, and how much of it the provider had cached.
	 *
	 * The same two numbers blit's terminal footer carries, by the same arithmetic
	 * — they are what this harness is *for*, and a front end that drops them is
	 * asking a person to open a second window to see whether the last change
	 * helped. Read once per step rather than per repaint: it is a file.
	 */
	spending() {
		const step = this.session.ws.data.step;
		if (this.spentAt !== step) {
			this.spentAt = step;
			const usage = this.session.ws.totalUsage();
			const prompt = usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0;
			this.spent = usage
				? { cost: usage.cost.total, cached: prompt ? usage.cacheRead / prompt : 0 }
				: null;
		}
		return this.spent;
	}

	state() {
		// `session.ws` rather than `this.ws`: `/new` replaces the workspace, and a
		// page drawing the old one would be drawing a session nobody is in.
		return snapshot(this.session.ws, {
			spending: this.spending(),
			busy: this.busyText,
			feed: this.feed.slice(-120),
			doc: this.doc,
			steps: this.cachedFrames().map((frame) => frame.step),
		});
	}

	/**
	 * Something happened. Throttled to a frame: one step can produce a dozen
	 * actions and each of them changes the workspace, but nobody needs twelve
	 * repaints — and the snapshot itself is only taken if somebody is looking,
	 * which is the caller's business rather than this one's.
	 */
	emit() {
		if (this.pending) return;
		this.pending = setTimeout(() => {
			this.pending = null;
			this.notify(this.key);
		}, 40);
	}
}

/** Docs come from the same code that draws them for a terminal, so: no escapes. */
function strip(text) {
	// biome-ignore lint: the control character class is the point.
	return text.replace(/\x1b\[[0-9;]*m/g, "");
}

/** The prompt that frame was looking at, rebuilt from the windows it stored. */
function screenFromFrame(frame) {
	const windows = [...(frame.windows ?? [])]
		.filter((win) => win.onScreen)
		.sort((a, b) => a.paint - b.paint);
	if (!windows.length) return `(no windows — step ${frame.step})`;
	const blocks = windows.map((win) => {
		const bits = [`${win.id} ${win.app}`];
		if (win.title) bits.push(win.title);
		if (win.holding && win.holding !== win.title) bits.push(win.holding);
		if (win.buffered) bits.push(`ln ${win.from}–${win.to}/${win.buffered}`);
		if (win.locked) bits.push("locked");
		return [`─── ${bits.join(" · ")} ───`, ...(win.lines ?? [])].join("\n");
	});
	return `WORKSPACE · step ${frame.step}\n\n${blocks.join("\n\n")}`;
}

function windowsFromFrame(frame) {
	return [...(frame.windows ?? [])]
		.sort((a, b) => (a.paint < 0) - (b.paint < 0) || a.paint - b.paint)
		.map((win) => ({
			id: win.id,
			app: win.app,
			title: win.title,
			status: win.holding,
			locked: win.locked,
			focused: win.focused,
			collapsed: false,
			onScreen: win.onScreen,
			paint: win.paint,
			budget: win.budget,
			weight: win.weight,
			fixed: win.fixed,
			changedAt: win.changedAt,
			view: { from: win.from, to: win.to, total: win.buffered, cost: win.cost },
			replay: true,
			data: { lines: win.lines ?? [] },
		}));
}

function outputOf(frame) {
	return {
		step: frame.step,
		thinking: frame.thinking ?? "",
		text: frame.text ?? "",
		calls: (frame.actions ?? []).map((action) => ({
			name: action.name,
			arguments: action.arguments ?? {},
		})),
	};
}
