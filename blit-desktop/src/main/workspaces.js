/** Workspaces as files: making one, describing one, listing them.
 *
 * Split from `agent.js` because these are questions about a *directory* — what
 * chats are in it, what a new one should be configured with, which providers
 * there is a key for — and none of them need a running agent. `agent.js` is the
 * other half: one live session and the events it produces. They were one file
 * doing four jobs, and the rail's listing kept being read as part of the loop.
 */

import { existsSync, mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { bootstrapWorkspace, toolsFor } from "../../../blit/src/actions.ts";
import { DEFAULT_APPS, getApp } from "../../../blit/src/apps/index.ts";
import { loadEnv } from "../../../blit/src/env.ts";
import { allModels, FAUX_PROVIDER, screenBudgetFor } from "../../../blit/src/models.ts";
import { systemPrompt } from "../../../blit/src/prompt.ts";
import { estimateTokens } from "../../../blit/src/render.ts";
import { screenFromContext, Workspace } from "../../../blit/src/workspace.ts";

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
export function screenFor(config) {
	const overhead =
		estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined)) +
		estimateTokens(JSON.stringify(toolsFor(config.apps)));
	const policy = screenFromContext(config.contextBudget ?? DEFAULT_CONTEXT, overhead);
	const affordable = screenBudgetFor(config, overhead);
	return affordable ? Math.min(policy, affordable) : policy;
}

/** A fresh session in `workdir`, with whatever was picked for it. */
export async function createWorkspace(workdir, choice = {}) {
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
