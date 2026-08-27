/** Model wiring, on top of pi's LLM layer.
 *
 * pi owns provider catalogs, auth resolution and the wire protocols, so this is
 * thin: resolve a model from the built-in catalog, and offer a scripted `faux`
 * provider for offline runs.
 *
 * `faux` matters more here than in a normal harness: the interesting behaviour
 * of this experiment is *what the workspace looks like after N steps*, and that
 * can be exercised without an API key by queueing scripted turns
 * (`blit script <ws> '...'`).
 */

import {
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxThinking,
	fauxToolCall,
	parseJsonWithRepair,
	type Api,
	type FauxContentBlock,
	type Model,
	type Models,
	type MutableModels,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { withLiveCatalogs } from "./catalog.ts";
import { registerCustom } from "./providers.ts";
import {
	DEFAULT_CONTEXT_BUDGET,
	MIN_WINDOW_BUDGET,
	screenFromContext,
	UNKNOWN_MODEL_RESERVE,
	type WorkspaceConfig,
} from "./workspace.ts";

/** Offline provider id: responses come from the workspace's script queue. */
export const FAUX_PROVIDER = "faux";
const FAUX_MODEL = "faux";

export class ModelError extends Error {}

export interface Target {
	models: Models;
	model: Model<Api>;
}

/**
 * A `Models` collection with every provider pi ships registered — and every one
 * this machine has been told about.
 *
 * Both, in one call, because everything downstream asks the same question of it:
 * `resolveTarget` looks a workspace's model up here, the app's picker lists what
 * is here, and an endpoint you have to remember to register separately is one
 * that works in the picker and fails in the loop.
 */
export function allModels(): MutableModels {
	const models = builtinModels();
	registerCustom(models);
	// And whatever the services themselves last said. pi's catalog is generated
	// into a build and shipped, so on its own this list is as fresh as the pinned
	// dependency and no fresher; `refreshCatalog` is what keeps it current, and
	// this reads what that left on disk.
	withLiveCatalogs(models);
	return models;
}

/**
 * The screen budget this model can actually afford, or null if it is not known.
 *
 * A constant cannot be right for both a 200k model and a 1M one: 200k of window
 * content plus the system prompt and tool schemas *overflows* the smaller model,
 * and wastes four fifths of the larger. Both numbers are in the model's own
 * metadata, so the bound should be derived rather than picked.
 *
 * The reserve is the whole of `maxTokens`, because that is what the model may
 * emit — thinking included — and a prompt that leaves no room for the answer is
 * a prompt that fails at the last moment. Generous on purpose: the allocator
 * hands each window only what it can use, so a large ceiling costs nothing until
 * there is genuinely that much to show.
 */
export function screenBudgetFor(config: WorkspaceConfig, overheadTokens: number): number | null {
	if (config.provider === FAUX_PROVIDER || !config.model) return null;
	// A `baseUrl` points a catalogued name at a server nobody here has asked. The
	// id may say `claude-opus-5` and the endpoint may be a proxy in front of a
	// 32k model; the catalog is describing the provider's own service, not that
	// one. Treat it as unknown, because the two mistakes are not symmetrical —
	// keeping a reserve costs tokens, and trusting a window that is not there
	// kills the run at the first crowded turn.
	if (config.baseUrl) return null;
	const model = allModels().getModel(config.provider, config.model);
	const context = model?.contextWindow;
	if (!context) return null;
	const room = context - (model.maxTokens ?? 0) - overheadTokens;
	// A model whose metadata leaves no room at all is metadata to distrust, not a
	// reason to render nothing.
	return room > 2000 ? Math.floor(room) : null;
}

/**
 * The screen budget for a configuration: the smaller of what was asked for and
 * what the model can hold.
 *
 * Both halves existed already and every caller combined them by hand, three
 * times, which is three chances to disagree about what a context setting means.
 * The combination is the interesting part, so it lives in one place:
 *
 *   policy   what `--context` asked the request to cost, less the fixed parts
 *   physics  what the model can hold, less what it may emit
 *
 * When the model is unknown — `faux`, or metadata without a context window —
 * there is no physics to clamp against, and only then is anything held back for
 * the reply.
 */
export function screenBudget(config: WorkspaceConfig, overheadTokens: number): number {
	const policy = screenFromContext(config.contextBudget ?? DEFAULT_CONTEXT_BUDGET, overheadTokens);
	const affordable = screenBudgetFor(config, overheadTokens);
	if (affordable) return Math.min(policy, affordable);
	const context = config.contextBudget ?? DEFAULT_CONTEXT_BUDGET;
	return Math.max(MIN_WINDOW_BUDGET, policy - Math.min(UNKNOWN_MODEL_RESERVE, Math.floor(context * 0.25)));
}

export function resolveTarget(config: WorkspaceConfig, script = ""): Target {
	if (config.provider === FAUX_PROVIDER) return fauxTarget(script);

	if (!config.model) {
		throw new ModelError(
			`workspace has no model set — pi has no per-provider default, pick one with \`blit models ${config.provider}\``,
		);
	}
	const models = allModels();
	if (!models.getProvider(config.provider)) {
		throw new ModelError(`unknown provider '${config.provider}' — \`blit models\` lists the available ones`);
	}
	const found = models.getModel(config.provider, config.model);
	if (!found) {
		throw new ModelError(
			`unknown model '${config.model}' for provider '${config.provider}' — ` +
				`\`blit models ${config.provider}\` lists the available ones`,
		);
	}
	const model = config.baseUrl ? { ...found, baseUrl: config.baseUrl } : found;
	return { models, model };
}

// -- faux provider ------------------------------------------------------------

/** One recorded turn, in the shape the trajectory recorder and `replay` speak. */
export interface FauxTurn {
	thinking?: string;
	text?: string;
	calls?: { name: string; arguments?: unknown }[];
}

/** Serialise a turn as the single `json:` line `parseFauxScript` reads back. */
export function fauxTurnLine(turn: FauxTurn): string {
	// JSON escapes newlines, so a turn is always exactly one line — which is what
	// lets a whole trajectory be a file of one-line-per-step scripts.
	return `json: ${JSON.stringify(turn)}`;
}

/**
 * Parse one scripted turn. Recognised lines:
 *
 *     think: I should look around first
 *     text: opening a shell
 *     action: open {"app": "shell"}
 *     json: {"thinking": "...", "text": "...", "calls": [{"name": "open", "arguments": {}}]}
 *
 * `action:` is spelled that way because that is what the tools are here.
 *
 * The first three are for humans to write. `json:` is the lossless form the
 * trajectory recorder emits and `blit replay` consumes: the line-oriented
 * spellings eat leading whitespace, which is fine for a hand-written script and
 * fatal for a replay meant to reproduce a recording byte for byte.
 */
export function parseFauxScript(text: string): FauxContentBlock[] {
	const blocks: FauxContentBlock[] = [];
	for (const line of text.split(/\r?\n/)) {
		const match = /^\s*(think|text|action|tool_call|json):\s*(.*)$/.exec(line);
		if (!match) continue;
		const [, kind, rest = ""] = match;
		if (kind === "think") {
			blocks.push(fauxThinking(rest));
		} else if (kind === "text") {
			blocks.push(fauxText(rest));
		} else if (kind === "json") {
			let turn: FauxTurn;
			try {
				turn = parseJsonWithRepair<FauxTurn>(rest);
			} catch (error) {
				throw new ModelError(`faux script: 'json:' turn is not valid JSON: ${rest} (${String(error)})`);
			}
			if (turn.thinking) blocks.push(fauxThinking(turn.thinking));
			if (turn.text) blocks.push(fauxText(turn.text));
			for (const call of turn.calls ?? []) {
				blocks.push(fauxToolCall(call.name, (call.arguments ?? {}) as Record<string, unknown>));
			}
		} else {
			const space = rest.indexOf(" ");
			const name = space < 0 ? rest : rest.slice(0, space);
			const rawArgs = space < 0 ? "{}" : rest.slice(space + 1).trim() || "{}";
			let args: Record<string, unknown>;
			try {
				args = parseJsonWithRepair<Record<string, unknown>>(rawArgs);
			} catch (error) {
				throw new ModelError(
					`faux script: arguments for '${name}' are not valid JSON: ${rawArgs} (${String(error)})`,
				);
			}
			blocks.push(fauxToolCall(name, args));
		}
	}
	return blocks;
}

function fauxTarget(script: string): Target {
	const blocks = parseFauxScript(script);
	const content: FauxContentBlock[] = blocks.length
		? blocks
		: [fauxText("(faux: no scripted turns left — queue one with `blit script <workspace> '...'`)")];
	const faux = fauxProvider({ provider: FAUX_PROVIDER, models: [{ id: FAUX_MODEL, reasoning: true }] });
	faux.setResponses([
		fauxAssistantMessage(content, {
			stopReason: content.some((block) => block.type === "toolCall") ? "toolUse" : "stop",
		}),
	]);
	const models = allModels();
	models.setProvider(faux.provider);
	const model = models.getModel(FAUX_PROVIDER, FAUX_MODEL);
	if (!model) throw new ModelError("failed to register the faux provider");
	return { models, model };
}
