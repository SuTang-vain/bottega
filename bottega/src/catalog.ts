/** The model list, from the provider rather than from a build of a dependency.
 *
 * pi generates a catalog into its own `dist/` and ships it, so what bottega can
 * reach is whatever its pinned version was built against. That is wrong in a way
 * a version bump does not fix: measured the day this was written, OpenRouter
 * listed 417 models and the freshest pi knew 351. A bundled catalog is behind
 * again the morning after it ships.
 *
 * And it is not only a list. `resolveTarget` looks a workspace's model up in it
 * and throws when it is missing, so the catalog is a **gate** — a model the
 * service would happily serve cannot be chosen at all.
 *
 * ## Decorating, not forking
 *
 * pi already has the mechanism: a `Provider` may implement `refreshModels`, and
 * `Models.refresh()` drives it with the stored entry, an abort signal and a
 * transactional `publish`. Its OpenRouter provider simply does not — it is
 * static, so `refresh()` skips it.
 *
 * So this wraps rather than replaces. `Provider` does not expose the `api` it
 * was built with, which makes rebuilding it impossible and forking its
 * definition the obvious alternative; a fork would then have to track pi's auth
 * and base URL forever. A decorator needs neither: it answers `getModels()` with
 * the built-in list plus whatever the service last said, implements the
 * `refreshModels` pi was always willing to call, and delegates every other
 * method to the provider it wrapped.
 *
 * ## Why the cache is read synchronously
 *
 * `allModels()` is sync and is called from everywhere, including the model
 * lookup inside a step. Restoring through pi's store would make it async and
 * that would ripple into `resolveTarget`, the desktop and the command. The file is a few
 * hundred kilobytes of JSON on local disk, so it is read on construction, and
 * the network is only ever touched by `refreshCatalog`, which callers await when
 * they have somewhere to await.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bottegaHome } from "@bottega/host/store.ts";
import type { Api, Model, MutableModels, Provider, RefreshModelsContext } from "@earendil-works/pi-ai";

/** How long a fetched list is trusted before a refresh is worth the round trip. */
const FRESH_FOR = 6 * 60 * 60 * 1000;

interface Cached {
	models: Model<Api>[];
	checkedAt: number;
	etag?: string;
}

/** Beside `.env` and `settings.json`: what this machine knows, not what a build did. */
function cacheFile(provider: string): string {
	return join(bottegaHome(), "catalog", `${provider}.json`);
}

function read(provider: string): Cached {
	const path = cacheFile(provider);
	if (!existsSync(path)) return { models: [], checkedAt: 0 };
	try {
		const held = JSON.parse(readFileSync(path, "utf8")) as Cached;
		return Array.isArray(held.models) ? held : { models: [], checkedAt: 0 };
	} catch {
		// A torn write or a shape from an older build. A stale catalog is a
		// degraded list; a crash on startup is not a degraded anything.
		return { models: [], checkedAt: 0 };
	}
}

function write(provider: string, held: Cached): void {
	const path = cacheFile(provider);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify(held));
}

/** What a service has to be able to answer for its list to be fetched. */
interface Live {
	/** Where the catalog is. */
	url: string;
	/** Its JSON, as pi models. Throws if the shape is not what it should be. */
	parse(body: unknown): Model<Api>[];
}

const LIVE: Record<string, Live> = {
	openrouter: {
		url: "https://openrouter.ai/api/v1/models",
		parse(body) {
			const rows = (body as { data?: unknown[] }).data;
			if (!Array.isArray(rows)) throw new Error("no `data` array");
			const models: Model<Api>[] = [];
			for (const raw of rows as Record<string, any>[]) {
				const id = String(raw.id ?? "");
				if (!id) continue;
				const price = (per: unknown) => (Number(per) || 0) * 1_000_000;
				models.push({
					id,
					name: String(raw.name ?? id),
					provider: "openrouter",
					api: "openai-completions",
					// The service's own numbers. These are the reason a fetched entry
					// beats a bundled one even for a model both know: the screen budget
					// is derived from `contextWindow`, so a stale number is a screen
					// sized for a model that no longer exists.
					contextWindow: Number(raw.context_length) || 0,
					maxTokens: Number(raw.top_provider?.max_completion_tokens) || 0,
					reasoning: Array.isArray(raw.supported_parameters) && raw.supported_parameters.includes("reasoning"),
					input: Array.isArray(raw.architecture?.input_modalities) ? raw.architecture.input_modalities : ["text"],
					cost: {
						input: price(raw.pricing?.prompt),
						output: price(raw.pricing?.completion),
						cacheRead: price(raw.pricing?.input_cache_read),
						cacheWrite: price(raw.pricing?.input_cache_write),
					},
					// A Model built from what OpenRouter says about itself, which is less than
					// the type asks for; what pi-ai actually reads is set above.
				} as unknown as Model<Api>);
			}
			if (!models.length) throw new Error("the catalog was empty");
			return models;
		},
	},
};

/**
 * Give every service we can list a live half, restored from disk.
 *
 * The built-in entry wins for an id both know — it is curated, and it carries the
 * aliases pi invents (`~anthropic/claude-opus-latest`) that no service lists —
 * so what a fetch buys is reach, never a regression.
 */
export function withLiveCatalogs(models: MutableModels): void {
	for (const [id, live] of Object.entries(LIVE)) {
		const base = models.getProvider(id);
		if (!base) continue;
		let held = read(id);
		const decorated: Provider = {
			id: base.id,
			name: base.name,
			auth: base.auth,
			...(base.baseUrl ? { baseUrl: base.baseUrl } : {}),
			...(base.headers ? { headers: base.headers } : {}),
			getModels() {
				const built = base.getModels();
				const known = new Set(built.map((model) => model.id));
				// A fetched entry knows what the service said about the model and
				// nothing about how pi reaches the service: the endpoint, the headers,
				// the compatibility switches (which thinking format, whether a
				// developer role exists) are the provider's, and a bundled sibling
				// carries them. Without them pi-ai fell over on the first request to
				// any model the bundle did not know.
				const shape = built[0] as (Model<Api> & { compat?: unknown; headers?: unknown }) | undefined;
				const wire = shape
					? {
							...(shape.baseUrl ? { baseUrl: shape.baseUrl } : {}),
							...(shape.headers ? { headers: shape.headers } : {}),
							...(shape.compat ? { compat: shape.compat } : {}),
						}
					: {};
				return [
					...built,
					...held.models.filter((model) => !known.has(model.id)).map((model) => ({ ...wire, ...model })),
				];
			},
			async refreshModels(context: RefreshModelsContext) {
				if (!context.allowNetwork) return;
				if (!context.force && Date.now() - held.checkedAt < FRESH_FOR) return;
				const response = await fetch(live.url, {
					signal: context.signal,
					headers: held.etag ? { "if-none-match": held.etag } : {},
				});
				// Nothing changed, and the service said so cheaply. Still a check.
				if (response.status === 304) {
					held = { ...held, checkedAt: Date.now() };
					write(id, held);
					return;
				}
				if (!response.ok) throw new Error(`${live.url} answered ${response.status}`);
				const next = live.parse(await response.json());
				const etag = response.headers.get("etag");
				held = { models: next, checkedAt: Date.now(), ...(etag ? { etag } : {}) };
				write(id, held);
			},
			stream: (...args) => base.stream(...(args as Parameters<Provider["stream"]>)),
			streamSimple: (...args) => base.streamSimple(...(args as Parameters<Provider["streamSimple"]>)),
			...(base.filterModels ? { filterModels: base.filterModels.bind(base) } : {}),
			...(base.fetchDeferred ? { fetchDeferred: base.fetchDeferred.bind(base) } : {}),
			...(base.cancelDeferred ? { cancelDeferred: base.cancelDeferred.bind(base) } : {}),
		};
		models.setProvider(decorated);
	}
}

/**
 * Ask every listable service what it has now.
 *
 * Never throws: a machine with no network still has a catalog, and the answer to
 * "what models are there" should degrade to "what there were" rather than to an
 * error. What went wrong comes back so a caller with somewhere to print it can.
 */
export async function refreshCatalog(models: MutableModels, force = false): Promise<Map<string, Error>> {
	const result = await models.refresh({ providers: Object.keys(LIVE), allowNetwork: true, force });
	return new Map(result.errors);
}

/** Whether anything is due a look, so a caller can skip the await entirely. */
export function catalogIsStale(): boolean {
	return Object.keys(LIVE).some((id) => Date.now() - read(id).checkedAt >= FRESH_FOR);
}
