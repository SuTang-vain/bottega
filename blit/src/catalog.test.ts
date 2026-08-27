/** The live catalog: what the service says, kept where a build cannot go stale.
 *
 * `fetch` is the seam. Everything above it is the real thing — the real
 * decorator over pi's real provider, the real mapping into pi models, the real
 * file on disk that a second process reads — so a wrong field name or a
 * shadowed built-in is a failing test rather than a model nobody can select.
 *
 *     node --test src/catalog.test.ts
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, test } from "node:test";
import { catalogIsStale, refreshCatalog } from "./catalog.ts";
import { allModels } from "./models.ts";

const home = mkdtempSync(join(tmpdir(), "blit-catalog-"));
process.env.BLIT_HOME = home;
// pi skips a provider with no credential, which is right and would make every
// test here a silent no-op.
process.env.OPENROUTER_API_KEY = "sk-or-test";

const real = globalThis.fetch;
let answers: (() => Response)[] = [];
let asked: { url: string; headers: Record<string, string> }[] = [];

function answer(body: unknown, init: { status?: number; etag?: string } = {}): () => Response {
	return () =>
		new Response(init.status === 304 ? null : JSON.stringify(body), {
			status: init.status ?? 200,
			headers: init.etag ? { etag: init.etag } : {},
		});
}

/** One model, in OpenRouter's own shape. */
function row(id: string, extra: Record<string, unknown> = {}) {
	return {
		id,
		name: id,
		context_length: 262144,
		top_provider: { max_completion_tokens: 8192 },
		supported_parameters: ["reasoning"],
		pricing: { prompt: "0.000001", completion: "0.000002" },
		...extra,
	};
}

const cacheFile = join(home, ".blit", "catalog", "openrouter.json");

beforeEach(() => {
	answers = [];
	asked = [];
	rmSync(join(home, ".blit", "catalog"), { recursive: true, force: true });
	globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
		asked.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
		const next = answers.shift();
		if (!next) throw new Error("nothing left to answer with");
		return next();
	}) as typeof fetch;
});

after(() => {
	globalThis.fetch = real;
	rmSync(home, { recursive: true, force: true });
});

describe("the live catalog", () => {
	test("a fetched model becomes selectable, and is kept for the next process", async () => {
		answers = [answer({ data: [row("qwen/qwen9-brand-new")] }, { etag: '"v1"' })];
		const models = allModels();
		assert.equal(models.getModel("openrouter", "qwen/qwen9-brand-new"), undefined, "not in any build");

		assert.equal((await refreshCatalog(models, true)).size, 0);
		assert.equal(asked[0]?.url, "https://openrouter.ai/api/v1/models");

		const found = models.getModel("openrouter", "qwen/qwen9-brand-new");
		assert.ok(found, "a model the service lists has to be selectable — the catalog is a gate, not a list");
		assert.equal(found.contextWindow, 262144, "the service's own number: the screen budget is derived from it");
		assert.equal(found.reasoning, true);

		// A second process must not have to fetch to know what the first learned.
		assert.ok(existsSync(cacheFile));
		assert.ok(allModels().getModel("openrouter", "qwen/qwen9-brand-new"), "the cache is read on construction");
	});

	test("a built-in entry wins over a fetched one of the same name", async () => {
		const built = allModels().getModel("openrouter", "qwen/qwen3-32b");
		assert.ok(built, "this test is about a model both know");
		answers = [answer({ data: [row("qwen/qwen3-32b", { context_length: 7 })] })];
		const models = allModels();
		await refreshCatalog(models, true);
		assert.equal(
			models.getModel("openrouter", "qwen/qwen3-32b")?.contextWindow,
			built.contextWindow,
			"a fetch buys reach, never a regression — the built-in list is curated and carries pi's own aliases",
		);
	});

	test("nothing changed is a cheap answer, and still counts as a check", async () => {
		answers = [answer({ data: [row("a/one")] }, { etag: '"v1"' }), answer(null, { status: 304 })];
		const models = allModels();
		await refreshCatalog(models, true);
		assert.equal(catalogIsStale(), false);
		await refreshCatalog(models, true);
		assert.equal(asked[1]?.headers["if-none-match"], '"v1"', "the validator has to go back out");
		assert.ok(models.getModel("openrouter", "a/one"), "a 304 keeps what it had");
	});

	test("a service that cannot be reached degrades to what it last said, and says so", async () => {
		answers = [answer({ data: [row("a/one")] })];
		const models = allModels();
		await refreshCatalog(models, true);

		answers = [
			() => {
				throw new Error("getaddrinfo ENOTFOUND");
			},
		];
		const again = allModels();
		const errors = await refreshCatalog(again, true);
		assert.equal(errors.size, 1, "a list quietly falling back looks exactly like a list that is right");
		assert.match([...errors.values()][0]?.message ?? "", /ENOTFOUND/);
		assert.ok(again.getModel("openrouter", "a/one"), "a machine with no network still has a catalog");
	});

	test("a catalog that will not parse is refused rather than kept", async () => {
		answers = [answer({ data: [row("a/one")] })];
		const models = allModels();
		await refreshCatalog(models, true);
		answers = [answer({ nonsense: true })];
		const errors = await refreshCatalog(models, true);
		assert.equal(errors.size, 1);
		assert.ok(models.getModel("openrouter", "a/one"), "and the last good list is still there");
		assert.match(readFileSync(cacheFile, "utf8"), /a\/one/, "the file was not overwritten with nothing");
	});
});
