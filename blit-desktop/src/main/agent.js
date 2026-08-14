/** blit, running in the main process, with a window where the terminal was.
 *
 * `Session` already takes a `Presenter` — `turn`, `action`, `note`, `show`,
 * `busy`, `reset` — and the TUI is one implementation of it. This is another:
 * every callback becomes an event, and after each of them the workspace is
 * snapshotted and sent to the page. There is no second model of the agent's
 * state anywhere in this app; there is one workspace, and the page is a view of
 * it, exactly as the prompt is.
 */

import { existsSync, mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { bootstrapWorkspace, toolsFor } from "../../../blit/src/actions.ts";
import { DEFAULT_APPS, getApp } from "../../../blit/src/apps/index.ts";
import { loadEnv } from "../../../blit/src/env.ts";
import { allModels, FAUX_PROVIDER, screenBudgetFor } from "../../../blit/src/models.ts";
import { systemPrompt } from "../../../blit/src/prompt.ts";
import { estimateTokens, renderWorkspace } from "../../../blit/src/render.ts";
import { Session } from "../../../blit/src/session.ts";
import { screenFromContext, Workspace } from "../../../blit/src/workspace.ts";
import { snapshot } from "./snapshot.js";

/**
 * Mirrors `defaultProvider()` in blit's cli.ts, which is not exported.
 *
 * The duplication is deliberate and small: a person opening this app has not
 * passed `--provider`, and asking them to before they can say anything is the
 * kind of thing a harness does and an app does not.
 */
const PROVIDER_KEYS = [
	["openrouter", "OPENROUTER_API_KEY"],
	["anthropic", "ANTHROPIC_API_KEY"],
	["openai", "OPENAI_API_KEY"],
	["google", "GEMINI_API_KEY"],
];
/**
 * A context is a budget, not a capacity, and 64k is a working desk.
 *
 * blit's own default is 256k because a harness being measured should be given
 * the whole window. Somebody talking to an agent wants the cheaper, faster,
 * sharper screen — and the point of this experiment is that a bounded screen
 * forces useful choices, which a quarter-million-token one does not.
 */
export const DEFAULT_CONTEXT = 64_000;

/** What `--thinking` takes. blit stores `null` for off. */
export const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const DEFAULT_MODELS = {
	openrouter: "anthropic/claude-opus-5",
	anthropic: "claude-opus-5",
	openai: "gpt-5.6-sol",
	google: "gemini-3.1-pro-preview",
};

function defaultTarget() {
	for (const [provider, key] of PROVIDER_KEYS) {
		if (process.env[key]) return { provider, model: DEFAULT_MODELS[provider] };
	}
	return null;
}

/**
 * How much screen a configuration affords.
 *
 * Two bounds and they are different questions: what the model *can* take is
 * physics (`screenBudgetFor`, from its own metadata), and how much of that we
 * *choose* to spend is policy (`screenFromContext`, from `contextBudget`). The
 * smaller wins. Both are recomputed whenever either changes, which is what makes
 * the context size something you can turn on a session that already exists — the
 * screen is a projection of the apps, not a record of them, so it can simply be
 * projected again at a different size.
 */
function screenFor(config) {
	const overhead =
		estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined)) +
		estimateTokens(JSON.stringify(toolsFor(config.apps)));
	const policy = screenFromContext(config.contextBudget ?? DEFAULT_CONTEXT, overhead);
	const affordable = screenBudgetFor(config, overhead);
	return affordable ? Math.min(policy, affordable) : policy;
}

/** A fresh session in `workdir`, with whatever was picked for it. */
async function createWorkspace(workdir, choice = {}) {
	const target = choice.provider ? { provider: choice.provider, model: choice.model } : defaultTarget();
	if (!target) {
		throw new Error(
			"no API key found. Put one in ~/.blit/.env or the environment:\n" +
				PROVIDER_KEYS.map(([provider, key]) => `  ${key}=…    (${provider})`).join("\n"),
		);
	}
	if (!existsSync(workdir)) mkdirSync(workdir, { recursive: true });
	const config = {
		provider: target.provider,
		model: target.model ?? null,
		baseUrl: null,
		thinking: choice.thinking && choice.thinking !== "off" ? choice.thinking : null,
		workdir,
		apps: [...DEFAULT_APPS],
		order: "stable",
		retries: 3,
		contextBudget: choice.contextBudget ?? DEFAULT_CONTEXT,
		instructions: null,
	};
	for (const app of config.apps) getApp(app);
	return bootstrapWorkspace(Workspace.newSessionId(), config, { budget: screenFor(config), cwd: workdir });
}

/**
 * The providers there is a key for, and what each of them offers.
 *
 * Only the configured ones: a list of forty providers you cannot use is a list
 * nobody reads. `faux` is always there, because it needs nothing.
 */
export async function catalog() {
	const models = allModels();
	const providers = [...models.getProviders()];
	const configured = await Promise.all(
		providers.map(async (provider) => {
			try {
				return (await models.checkAuth(provider.id)) ? provider.id : null;
			} catch {
				return null; // a provider that cannot be asked is simply not offered
			}
		}),
	);
	const usable = new Set(configured.filter(Boolean));
	const list = providers
		.filter((provider) => usable.has(provider.id))
		.map((provider) => ({
			id: provider.id,
			name: provider.name ?? provider.id,
			models: [...models.getModels(provider.id)]
				.map((model) => ({
					id: model.id,
					context: model.contextWindow ?? 0,
					reasoning: Boolean(model.reasoning),
				}))
				.sort((a, b) => a.id.localeCompare(b.id)),
		}));
	list.push({ id: FAUX_PROVIDER, name: "faux — offline, scripted", models: [{ id: FAUX_PROVIDER, context: 0, reasoning: false }] });
	return { providers: list, suggested: defaultTarget(), context: DEFAULT_CONTEXT, thinking: THINKING };
}

/**
 * When this chat last *did* something.
 *
 * Not the session directory's mtime, which is what `Workspace.sessions` sorts
 * by: merely opening a chat writes `workspace.json` (blit records that somebody
 * is in the room), so a rail ordered by that reshuffles itself every time you
 * click it — the list moves under the pointer for no reason anybody can see.
 * `frames.jsonl` gains a line per step and is touched by nothing else, so it is
 * the honest answer to "has anything happened here".
 */
function activeAt(root, fallback) {
	try {
		return statSync(join(root, "frames.jsonl")).mtimeMs;
	} catch {
		// Nothing has ever run here, so the only honest time is when it was made.
		// Not `workspace.json`'s mtime — that is `Workspace.sessions`'s answer, and
		// it is exactly the one that moves when you merely open the chat.
		try {
			const born = statSync(join(root, "workspace.json")).birthtimeMs;
			return born || fallback;
		} catch {
			return fallback;
		}
	}
}

/** Chats in a directory, most recently *worked in* first. */
export function sessionsIn(workdir) {
	return Workspace.sessions(workdir)
		.map((session) => {
			let opening = "";
			let model = "";
			try {
				const ws = Workspace.open(session.id, workdir);
				model = ws.data.config.model ?? ws.data.config.provider;
				const chat = ws.windows.find((win) => win.app === "chat");
				const turns = Array.isArray(chat?.state.turns) ? chat.state.turns : [];
				opening = turns.find((turn) => turn.who === "user")?.text.replace(/\s+/g, " ").slice(0, 90) ?? "";
			} catch {
				// A half-written session directory should not take the rail down with it.
			}
			return { id: session.id, at: activeAt(session.root, session.at), opening, model };
		})
		.sort((a, b) => b.at - a.at);
}

/**
 * Every directory blit has been run in, in a fixed order.
 *
 * Alphabetical, deliberately: a project is a place, and a list of places that
 * rearranges itself is one you have to re-read every time you look at it. Only
 * the chats inside a project move, and only when one of them does something.
 */
export function projects() {
	return Workspace.projectRoots()
		.map((root) => ({ workdir: root, sessions: sessionsIn(root) }))
		.filter((project) => project.sessions.length)
		.sort((a, b) => a.workdir.localeCompare(b.workdir));
}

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

		const view = {
			turn: () => this.emit(),
			action: (entry) => {
				this.feed.push({ kind: "action", tool: entry.tool, args: entry.args, note: entry.note, id: entry.id });
				if (this.feed.length > 300) this.feed.splice(0, this.feed.length - 300);
				this.emit();
			},
			note: (text) => {
				if (this.replaying) return;
				this.feed.push({ kind: "note", note: text, id: `n${this.feed.length}` });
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

	screenText() {
		return renderWorkspace(this.session.ws);
	}

	dismissDoc() {
		this.doc = null;
	}

	async leave() {
		this.session.leave();
		await this.running.catch(() => {});
	}

	state() {
		// `session.ws` rather than `this.ws`: `/new` replaces the workspace, and a
		// page drawing the old one would be drawing a session nobody is in.
		return snapshot(this.session.ws, {
			busy: this.busyText,
			feed: this.feed.slice(-120),
			doc: this.doc,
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
