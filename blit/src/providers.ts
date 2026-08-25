/** Endpoints that are not in pi's catalog: your own proxy, a gateway, a vLLM box.
 *
 * pi ships thirty-eight providers and every one of them is a *service* — a name,
 * a URL and a price list somebody maintains. What it cannot ship is the endpoint
 * on your own network, and there is nothing exotic about that endpoint: it
 * speaks one of three wire protocols pi already implements, and the only things
 * pi does not know are where it is and what it is called.
 *
 * So this is a small file: read those facts from `~/.blit/providers.json`, and
 * hand each one to `createProvider` with the API implementation it names. From
 * there it is a provider like any other — it appears in `blit models`, it can be
 * a workspace's `provider`, and its key is resolved the way every other key is.
 *
 * The key lives in `~/.blit/.env` like the rest, under a variable derived from
 * the id, because a second place to keep a secret is a second place to leak one.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createProvider, envApiKeyAuth, type Api, type Model, type MutableModels } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";

/**
 * The protocols an endpoint can speak, and what a base URL for each looks like.
 *
 * The two paths differ and it matters: pi drives the official SDKs, and the
 * OpenAI one appends `/chat/completions` to the base URL while the Anthropic one
 * appends `/v1/messages`. Somebody pasting a URL cannot be expected to know
 * that, so the hint travels with the choice.
 */
export const APIS = {
	"openai-completions": {
		label: "OpenAI-compatible",
		hint: "https://host/v1",
		// `/models` under the same prefix, which almost every OpenAI-compatible
		// server implements because the SDK's `models.list()` calls it.
		list: (baseUrl: string) => `${baseUrl.replace(/\/$/, "")}/models`,
		headers: (key: string) => ({ authorization: `Bearer ${key}` }),
	},
	"openai-responses": {
		label: "OpenAI Responses",
		hint: "https://host/v1",
		list: (baseUrl: string) => `${baseUrl.replace(/\/$/, "")}/models`,
		headers: (key: string) => ({ authorization: `Bearer ${key}` }),
	},
	"anthropic-messages": {
		label: "Anthropic-compatible",
		hint: "https://host   (no /v1)",
		list: (baseUrl: string) => `${baseUrl.replace(/\/$/, "")}/v1/models`,
		headers: (key: string) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
	},
} as const;

export type CustomApi = keyof typeof APIS;

export interface CustomModel {
	id: string;
	/** What the endpoint can hold. Guessed wrong, the screen overflows, so it is asked for. */
	context: number;
	maxTokens: number;
	reasoning: boolean;
}

export interface CustomProvider {
	id: string;
	name: string;
	api: CustomApi;
	baseUrl: string;
	models: CustomModel[];
}

/** Where the definitions live. `BLIT_HOME` for the same reason the store honours it. */
export function providersFile(): string {
	return join(process.env.BLIT_HOME ?? process.env.HOME ?? homedir(), ".blit", "providers.json");
}

/**
 * The environment variable a custom provider's key is kept in.
 *
 * Derived rather than chosen, so that nothing has to remember a second name, and
 * prefixed so it cannot collide with a variable pi already means something by.
 */
export function keyVar(id: string): string {
	return `BLIT_KEY_${id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;
}

/** An id from a name: what a person typed, in the shape a provider id must be. */
export function providerId(name: string): string {
	return name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function isCustom(value: unknown): value is CustomProvider {
	const entry = value as Partial<CustomProvider> | null;
	return Boolean(
		entry &&
			typeof entry.id === "string" &&
			typeof entry.name === "string" &&
			typeof entry.baseUrl === "string" &&
			typeof entry.api === "string" &&
			entry.api in APIS &&
			Array.isArray(entry.models),
	);
}

/** What is defined, or nothing. A broken file must not take the app down with it. */
export function customProviders(): CustomProvider[] {
	const file = providersFile();
	if (!existsSync(file)) return [];
	try {
		const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
		const list = Array.isArray(parsed) ? parsed : [];
		return list.filter(isCustom).map((entry) => ({
			...entry,
			models: entry.models
				.filter((model): model is CustomModel => Boolean(model && typeof model.id === "string"))
				.map((model) => ({
					id: model.id,
					context: Number(model.context) || 128_000,
					maxTokens: Number(model.maxTokens) || defaultMaxTokens(Number(model.context) || 128_000),
					reasoning: Boolean(model.reasoning),
				})),
		}));
	} catch {
		return [];
	}
}

export function writeCustomProviders(list: CustomProvider[]): void {
	const file = providersFile();
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	writeFileSync(file, `${JSON.stringify(list, null, "\t")}\n`);
}

/**
 * What to leave for the reply when nobody said.
 *
 * A reserve is subtracted from the window to size the screen, so too large
 * wastes the context and too small kills the run at the last moment. An eighth,
 * capped, is generous for a chat model and survives a 32k endpoint.
 */
export function defaultMaxTokens(context: number): number {
	return Math.max(1024, Math.min(16_384, Math.floor(context / 8)));
}

function toModel(provider: CustomProvider, model: CustomModel): Model<Api> {
	return {
		id: model.id,
		name: model.id,
		api: provider.api,
		provider: provider.id,
		baseUrl: provider.baseUrl,
		reasoning: model.reasoning,
		input: ["text"],
		// Zeroes, and honestly so: nobody knows what an endpoint on your own
		// network charges. The bill on screen then reads 0, which is a truthful
		// "not known here" rather than a number made up for it.
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: model.context,
		maxTokens: model.maxTokens,
	};
}

/**
 * Register every custom endpoint into a collection.
 *
 * Skips a provider whose id is already taken: a definition here should extend
 * pi's catalog, not quietly replace a name in it — being told `openai` means
 * something else on this machine is a debugging session nobody asked for.
 */
export function registerCustom(models: MutableModels): void {
	for (const provider of customProviders()) {
		if (models.getProvider(provider.id)) continue;
		models.setProvider(
			createProvider({
				id: provider.id,
				name: provider.name,
				baseUrl: provider.baseUrl,
				auth: { apiKey: envApiKeyAuth(`${provider.name} API key`, [keyVar(provider.id)]) },
				models: provider.models.map((model) => toModel(provider, model)),
				api:
					provider.api === "anthropic-messages"
						? anthropicMessagesApi()
						: provider.api === "openai-responses"
							? openAIResponsesApi()
							: openAICompletionsApi(),
			}),
		);
	}
}
