/** Workspaces as files: making one, describing one, listing them.
 *
 * Split from `agent.js` because these are questions about a *directory* — what
 * chats are in it, what a new one should be configured with, which providers
 * there is a key for — and none of them need a running agent. `agent.js` is the
 * other half: one live session and the events it produces. They were one file
 * doing four jobs, and the rail's listing kept being read as part of the loop.
 */

import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { slack } from "@umwelt/app-slack/index.ts";
import { DEFAULT_APPS, installStandardApps } from "@umwelt/apps/index.ts";
import { bootstrapWorkspace, toolsFor } from "@umwelt/core/actions.ts";
import { getApp, knownApps, registerApps } from "@umwelt/core/app.ts";
import { systemPrompt } from "@umwelt/core/prompt.ts";
import { estimateTokens } from "@umwelt/core/render.ts";
import { transcript } from "@umwelt/core/roles.ts";
import { Workspace } from "@umwelt/core/workspace.ts";
import { allModels, FAUX_PROVIDER, screenBudget } from "../../src/models.ts";
import { readSettings } from "../../src/settings.ts";
import { blitStore } from "../../src/store.ts";
import { offered } from "./keys.js";

installStandardApps();
registerApps(slack);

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
export const DEFAULT_THINKING = "medium";

/**
 * Whichever offered provider has a key, and the best model it has.
 *
 * A person opening this app has not passed `--provider`, and asking them to
 * before they can say anything is the kind of thing a harness does and an app
 * does not. `PROVIDERS` is already in the order they are worth reaching for, so
 * this is the first one that can answer — and the model each one defaults to is
 * `keys.js`'s to say, beside the key that unlocks it.
 */
function defaultTarget() {
	const ready = offered().find((provider) => process.env[provider.env]);
	// `provider`, not `id`: a row is a brand and pi's provider is the service the
	// key is for — `moonshot` is what the panel calls it, `moonshotai-cn` is what
	// a workspace has to say.
	return ready ? { provider: ready.provider, model: ready.model } : null;
}

/**
 * How much screen a configuration affords: what was asked for, clamped by what
 * the model can hold. Recomputed whenever either changes, which is what makes
 * the context size something you can turn on a session that already exists — the
 * screen is a projection of the apps, not a record of them, so it can simply be
 * projected again at a different size.
 */
export function screenFor(config) {
	const overhead =
		estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined)) +
		estimateTokens(JSON.stringify(toolsFor(config.apps)));
	return screenBudget({ ...config, contextBudget: config.contextBudget ?? DEFAULT_CONTEXT }, overhead);
}

/** A fresh session in `workdir`, with whatever was picked for it. */
export async function createWorkspace(workdir, choice = {}) {
	const defaults = readSettings().defaults;
	const thinking = choice.thinking ?? defaults.thinking ?? DEFAULT_THINKING;
	const apps =
		choice.apps ??
		(choice.slack
			? [...(defaults.apps ?? [...DEFAULT_APPS, "board"]), "slack"]
			: [...(defaults.apps ?? [...DEFAULT_APPS, "board"])]);
	const accounts = { ...(choice.accounts ?? {}), ...(choice.slack ? { slack: choice.slack } : {}) };
	const target = choice.provider ? { provider: choice.provider, model: choice.model } : defaultTarget();
	if (!target) {
		throw new Error("no API key yet — add one from the key panel, or export a provider's variable");
	}
	if (!existsSync(workdir)) mkdirSync(workdir, { recursive: true });
	/** @type {import("@umwelt/core/workspace.ts").WorkspaceConfig} */
	const config = {
		provider: target.provider,
		model: target.model ?? null,
		baseUrl: null,
		thinking: thinking !== "off" ? thinking : null,
		workdir,
		// A chat service is opt-in and per session: choosing an account is what
		// enables the app, because an app with no account behind it is a capability
		// the agent would find out it does not have by using it.
		apps: [...new Set(apps)],
		...(Object.keys(accounts).length ? { accounts } : {}),
		order: "stable",
		retries: 3,
		contextBudget: choice.contextBudget ?? defaults.context ?? DEFAULT_CONTEXT,
		instructions: choice.instructions?.trim() || null,
	};
	for (const app of config.apps) getApp(app);
	return bootstrapWorkspace(Workspace.newSessionId(), config, {
		store: blitStore(),
		budget: screenFor(config),
		cwd: workdir,
	});
}

/**
 * The providers there is a key for, and what each of them offers.
 *
 * Only the configured ones — a list of forty providers you cannot use is a list
 * nobody reads — plus the offered ones that have no key yet, named but empty.
 * Those are the point of `wants`: a provider that is missing from the picker
 * reads as unsupported, and the whole reason there is one provider on this
 * machine and not four is that nobody was ever asked for the other three keys.
 *
 * `faux` is always there, because it needs nothing.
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
	// One key, two endpoints, one account. Moonshot resolves `moonshotai` and
	// `moonshotai-cn` from the same variable, so pi reports both as configured and
	// exactly one of them will answer. Offering both is offering a 401 nobody can
	// diagnose; the panel asked which, and this is where the answer is spent.
	for (const brand of offered()) {
		for (const shadowed of brand.shadowed ?? []) usable.delete(shadowed);
	}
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
	list.push({
		id: FAUX_PROVIDER,
		name: "faux — offline, scripted",
		models: [{ id: FAUX_PROVIDER, context: 0, reasoning: false }],
	});
	// Named by brand, because that is the name somebody recognises and the one the
	// key panel will ask about. Choosing one opens the panel, not the picker.
	const wants = offered()
		.filter((provider) => !usable.has(provider.provider))
		.map((provider) => ({ id: provider.id, name: provider.name }));
	const defaults = readSettings().defaults;
	return {
		providers: list,
		wants,
		suggested: defaultTarget(),
		context: defaults.context ?? DEFAULT_CONTEXT,
		thinking: THINKING,
		defaults: {
			thinking: defaults.thinking ?? DEFAULT_THINKING,
			apps: defaults.apps ?? [...DEFAULT_APPS, "board"],
		},
		// Every app this build knows, as the sheet offers them. The conversation
		// cannot be dropped: a session nobody can talk to is not a session.
		apps: knownApps().map((name) => {
			const app = getApp(name);
			return {
				id: name,
				label: app.label ?? name.charAt(0).toUpperCase() + name.slice(1),
				about: app.about ?? app.summary,
				required: Boolean(app.conversation),
				account: name === "slack",
			};
		}),
	};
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
	return Workspace.sessions(blitStore(), workdir)
		.map((session) => {
			let opening = "";
			let model = "";
			try {
				const ws = Workspace.open(blitStore(), session.id, workdir);
				model = ws.data.config.model ?? ws.data.config.provider;
				// From the log, not from the chat window's state. The conversation used
				// to live in that window and this read it directly; when it moved out,
				// every chat in the rail was titled "New chat" — including the ones with
				// a first message showing in the header two inches above.
				opening =
					transcript(ws)
						.find((turn) => turn.who === "user")
						?.text.replace(/\s+/g, " ")
						.slice(0, 90) ?? "";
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
	return Workspace.projectRoots(blitStore())
		.map((root) => ({ workdir: root, sessions: sessionsIn(root) }))
		.filter((project) => project.sessions.length)
		.sort((a, b) => a.workdir.localeCompare(b.workdir));
}
