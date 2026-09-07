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
import { setApps } from "@umwelt/core/actions.ts";
import { systemPrompt } from "@umwelt/core/prompt.ts";
import { renderWorkspace } from "@umwelt/core/render.ts";
import { transcript } from "@umwelt/core/roles.ts";
import { Workspace } from "@umwelt/core/workspace.ts";
import { Session } from "../../src/session.ts";
import { blitStore } from "../../src/store.ts";
import { snapshot, windowFromFrame } from "./snapshot.js";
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
				this.said += 1;
				this.feed.push({
					kind: "action",
					id: `a${this.said}`,
					tool: entry.tool,
					args: entry.args,
					note: entry.note,
				});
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
				this.said += 1;
				this.feed.push({
					kind: "note",
					id: `n${this.said}`,
					note: text,
					after: this.saidCount(),
				});
				this.emit();
			},
			show: (doc) => {
				this.doc = { kind: doc.kind, title: doc.title, body: doc.body };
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
	 * How many turns have been said.
	 *
	 * Asked of whichever app holds the conversation, through core. This used to
	 * count an array inside the chat window's own state, and later read the log
	 * directly; both meant the desktop knew which app the person talks through,
	 * which is the one thing about the conversation it has no business knowing.
	 */
	saidCount() {
		return transcript(this.session.ws).length;
	}

	static keyFor(workdir, id) {
		return `${resolve(workdir)}::${id}`;
	}

	static async open({ workdir, session, choice }) {
		const dir = resolve(workdir);
		const ws = session ? Workspace.open(blitStore(), session, dir) : await createWorkspace(dir, choice);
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
	/**
	 * The person acts on an app from the page. The session applies it when it
	 * is safe and wakes the agent to look.
	 * @param {string} name
	 * @param {Record<string, unknown>} args
	 */
	act(name, args) {
		this.session.act({ type: "toolCall", id: `u${Date.now()}`, name, arguments: args });
		return { ok: true };
	}

	async configure(patch) {
		const ws = this.session.ws;
		const config = ws.data.config;
		if (patch.provider) config.provider = patch.provider;
		if ("model" in patch) config.model = patch.model || null;
		if ("thinking" in patch) config.thinking = patch.thinking && patch.thinking !== "off" ? patch.thinking : null;
		if (patch.contextBudget) config.contextBudget = patch.contextBudget;
		if ("instructions" in patch) config.instructions = patch.instructions?.trim() || null;
		const ctx = { workdir: config.workdir };
		// An account is what an app's windows are views of, so changing one closes
		// them: a channel list fetched as one workspace is not a list of another.
		for (const [app, account] of Object.entries(patch.accounts ?? {})) {
			if ((config.accounts?.[app] ?? "") === (account ?? "")) continue;
			const accounts = { ...(config.accounts ?? {}) };
			if (account) accounts[app] = account;
			else delete accounts[app];
			config.accounts = accounts;
			for (const win of [...ws.windows]) if (win.app === app) ws.remove(win.id);
		}
		if (patch.apps) {
			try {
				await setApps(ws, patch.apps, ctx);
			} catch (error) {
				return { ok: false, error: error instanceof Error ? error.message : String(error) };
			}
		}
		ws.data.viewport.budget = screenFor(config);
		ws.save();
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
			this.spent = usage ? { cost: usage.cost.total, cached: prompt ? usage.cacheRead / prompt : 0 } : null;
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

/** The prompt that frame was looking at, rebuilt from the windows it stored. */
function screenFromFrame(frame) {
	const windows = [...(frame.windows ?? [])].filter((win) => win.onScreen).sort((a, b) => a.paint - b.paint);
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
		.sort((a, b) => Number(a.paint < 0) - Number(b.paint < 0) || a.paint - b.paint)
		.map((win) => windowFromFrame(win));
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
