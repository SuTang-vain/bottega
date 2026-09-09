/** What a new session starts with, decided once for the desktop and the command line.
 *
 * The desktop and the headless command each made a workspace of their own, and
 * the two drifted: the same setting spelled twice is two defaults, and the
 * settings file grew keys — a default provider and model — that neither ever
 * read. So the config is made here, from what was chosen, then what the
 * settings file says, then what the front end decides for itself.
 *
 * Two things a front end does decide for itself, on purpose. The context:
 * 256k for the headless command, because a harness being measured should be
 * given the whole window; 64k for the desktop, because somebody talking to an
 * agent wants the cheaper, faster, sharper screen, and the point of this
 * experiment is that a bounded screen forces useful choices. And the reasoning
 * effort: `off` for the command, which the bench runs without a `--thinking`
 * flag, so its baseline is measured with reasoning off; `medium` for the
 * desktop, where a person is waiting on the answer and wants it thought about.
 */

import { existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_APPS } from "@umwelt/apps/index.ts";
import { accountId } from "@umwelt/channels/accounts.ts";
import { bootstrapWorkspace } from "@umwelt/core/actions.ts";
import { getApp } from "@umwelt/core/app.ts";
import { overheadTokens } from "@umwelt/core/prompt.ts";
import { type Order, screenBudget, type Workspace, type WorkspaceConfig } from "@umwelt/core/workspace.ts";
import { FAUX_PROVIDER, knownModel } from "./models.ts";
import { type Settings, settingsFile } from "./settings.ts";
import { blitStore } from "./store.ts";

/** What `--thinking` and the desktop's picker take. A workspace stores `null` for off. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Thinking = (typeof THINKING_LEVELS)[number];

export class ConfigError extends Error {}

/** What was chosen for a session, by a flag or a dialog. Everything absent is defaulted. */
export interface WorkspaceChoice {
	provider?: string;
	model?: string | null;
	baseUrl?: string | null;
	thinking?: Thinking | null;
	workdir: string;
	apps?: string[];
	/** App name → the account the app speaks as, as a person typed it. */
	accounts?: Record<string, string>;
	order?: Order;
	retries?: number;
	contextBudget?: number;
	instructions?: string | null;
}

/** What a front end decides for itself when neither the choice nor the settings say. */
export interface OwnDefaults {
	contextBudget: number;
	thinking: Thinking;
	/** A last resort for the provider: what the keys on this machine suggest, if anything. */
	suggest?: () => { provider: string; model?: string | null } | null;
}

function pickTarget(
	choice: WorkspaceChoice,
	defaults: Settings["defaults"],
	suggest: OwnDefaults["suggest"],
): { provider: string; model: string | null } {
	if (choice.provider) {
		// The offline provider has one model, so nobody should have to name it.
		const fallback = choice.provider === FAUX_PROVIDER ? FAUX_PROVIDER : null;
		return { provider: choice.provider, model: choice.model ?? fallback };
	}
	if (defaults.provider) return { provider: defaults.provider, model: choice.model ?? defaults.model ?? null };
	const suggested = suggest?.();
	if (suggested) return { provider: suggested.provider, model: choice.model ?? suggested.model ?? null };
	throw new ConfigError(
		`no provider to run on — pass one (\`blit models\` lists them), set defaults.provider in ${settingsFile()}, ` +
			"or add a key for one",
	);
}

/** Merge a choice, the settings and the front end's own defaults into one config. */
export function newWorkspaceConfig(choice: WorkspaceChoice, settings: Settings, own: OwnDefaults): WorkspaceConfig {
	const { provider, model } = pickTarget(choice, settings.defaults, own.suggest);
	const thinking = choice.thinking ?? settings.defaults.thinking ?? own.thinking;
	// An account name is one entry in the accounts map, not a field of its own:
	// the core config should not learn the name of every chat service anyone
	// installs. And it is an *id*: what a person typed, in the shape a name must be.
	const accounts = Object.fromEntries(
		Object.entries(choice.accounts ?? {})
			.map(([app, name]) => [app, accountId(name)])
			.filter(([, id]) => id),
	);
	// The choice beats the bench's `UMWELT_APPS`, which beats what the settings
	// say, which beats the whole standard set. An account named for an app
	// enables the app: a chat service is opt-in and per session, and choosing an
	// account is what opts in, because an app with no account behind it is a
	// capability the agent would find out it does not have by using it.
	const named = process.env.UMWELT_APPS?.split(",")
		.map((app) => app.trim())
		.filter(Boolean);
	const base = named?.length ? named : (settings.defaults.apps ?? [...DEFAULT_APPS]);
	const apps = [...new Set(choice.apps ?? [...base, ...Object.keys(accounts)])];
	const instructions = choice.instructions ?? null;
	return {
		provider,
		model,
		baseUrl: choice.baseUrl ?? null,
		thinking: thinking === "off" ? null : thinking,
		workdir: resolve(choice.workdir),
		apps,
		...(Object.keys(accounts).length ? { accounts } : {}),
		order: choice.order ?? "stable",
		retries: choice.retries ?? 3,
		contextBudget: choice.contextBudget ?? settings.defaults.context ?? own.contextBudget,
		instructions: instructions?.trim() ? instructions : null,
	};
}

/**
 * How much screen a configuration affords: what was asked for, clamped by what
 * the model can hold. Recomputed whenever either changes, which is what makes
 * the context size something you can turn on a session that already exists —
 * the screen is a projection of the apps, not a record of them, so it can
 * simply be projected again at a different size.
 */
export function screenFor(config: WorkspaceConfig): number {
	return screenBudget({ ...config, model: knownModel(config) }, overheadTokens(config.apps, config.instructions));
}

/**
 * A fresh session in `config.workdir`, its directory made and its apps checked
 * before anything is written. Keyed by the working directory, as every session
 * is: one directory per project under the home.
 */
export async function createWorkspace(
	name: string,
	config: WorkspaceConfig,
	options: { bare?: boolean } = {},
): Promise<Workspace> {
	if (!existsSync(config.workdir)) mkdirSync(config.workdir, { recursive: true });
	for (const app of config.apps) getApp(app); // fail early on a typo
	return bootstrapWorkspace(name, config, {
		store: blitStore(),
		budget: screenFor(config),
		cwd: config.workdir,
		bare: options.bare,
	});
}
