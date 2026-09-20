import { keyVar } from "@bottega/core/store.ts";
import { type Api, createProvider, envApiKeyAuth, type Model, type MutableModels } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { type Endpoint, readSettings, updateSettings } from "./settings.ts";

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

/** An id from a name: what a person typed, in the shape a provider id must be. */
export function providerId(name: string): string {
	return name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
}

/** The endpoints in the settings that speak a protocol this build has, as providers. */
export function customProviders(): CustomProvider[] {
	return readSettings()
		.endpoints.filter((entry): entry is Endpoint & { api: CustomApi } => entry.api in APIS)
		.map((entry) => ({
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
}

export function writeCustomProviders(list: CustomProvider[]): void {
	updateSettings((settings) => {
		settings.endpoints = list;
	});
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
