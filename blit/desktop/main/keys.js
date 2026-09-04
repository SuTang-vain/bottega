/** API keys: the providers this app offers, and the one file it keeps them in.
 *
 * blit resolves keys from the process environment — pi reads `OPENROUTER_API_KEY`
 * and the rest itself — so "adding a key" here is two things: writing a line to
 * `~/.blit/.env`, and setting the variable in this process so the change lands
 * without a relaunch. There is no second store and no format of our own; the
 * file is the same one `src/env.ts` already reads, which is what keeps the
 * CLI and this app talking to the same providers.
 *
 * The list is curated rather than pi's whole catalog. pi ships thirty-eight
 * providers, most of which are enterprise front ends (Bedrock, Vertex, Azure,
 * Copilot) or token plans that want more than a pasted string. A key dialog
 * offering all of them is a dialog nobody reads to the end of. Anything not on
 * this list still works — put its variable in the environment and `catalog()`
 * picks it up, because the model list is filtered by which providers have auth,
 * not by this table.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { keyVar, legacyKeyVar, storeDir } from "@umwelt/core/env.ts";
import { allModels } from "../../src/models.ts";
import { APIS, customProviders, defaultMaxTokens, providerId, writeCustomProviders } from "../../src/providers.ts";

/**
 * The file keys are written to. `src/env.ts` reads it for the CLI too.
 *
 * A function rather than a constant, and reading `BLIT_HOME` the way
 * `Workspace.home()` does: a module-level constant is evaluated when this file
 * is imported, which under a test is before the test has had a chance to say
 * where its home is. Nothing should write a key into somebody's real `~/.blit`
 * because a test asked it to.
 */
export function keysFile() {
	return join(storeDir(), ".env");
}

/**
 * The providers worth putting in front of somebody — as brands, each with the
 * services it actually runs.
 *
 * A brand is not always one endpoint. Five of these run a mainland-China service
 * and an international one: separate hosts, separate consoles, separate accounts,
 * and a key issued by one that the other rejects. pi models them as separate
 * providers, correctly; a list that shows only one of each is a list that cannot
 * describe half its users, and one that shows both as unrelated rows makes you
 * guess which of two identically-named entries you have an account with.
 *
 * So the row is the brand and the choice is the service, asked once, when the
 * key is added — because that is the moment the answer is known.
 *
 * `env` is pi's own variable, not a name invented here: it has to be, because pi
 * is what reads it. Two services can share one — Moonshot does — and that is the
 * case this file exists to handle: one key then configures both endpoints as far
 * as pi can tell, and only the person knows which of them will answer.
 */
export const PROVIDERS = [
	{
		id: "openrouter",
		name: "OpenRouter",
		services: [
			{
				id: "openrouter",
				env: "OPENROUTER_API_KEY",
				model: "openai/gpt-5.6-luna",
				console: "https://openrouter.ai/settings/keys",
			},
		],
	},
	{
		id: "anthropic",
		name: "Anthropic",
		services: [
			{
				id: "anthropic",
				env: "ANTHROPIC_API_KEY",
				model: "claude-opus-5",
				console: "https://console.anthropic.com/settings/keys",
			},
		],
	},
	{
		id: "openai",
		name: "OpenAI",
		services: [
			{ id: "openai", env: "OPENAI_API_KEY", model: "gpt-5.6-sol", console: "https://platform.openai.com/api-keys" },
		],
	},
	{
		id: "google",
		name: "Google",
		services: [
			{
				id: "google",
				env: "GEMINI_API_KEY",
				model: "gemini-3.1-pro-preview",
				console: "https://aistudio.google.com/apikey",
			},
		],
	},
	{
		id: "xai",
		name: "xAI",
		services: [{ id: "xai", env: "XAI_API_KEY", model: "grok-4.5", console: "https://console.x.ai" }],
	},
	{
		id: "deepseek",
		name: "DeepSeek",
		services: [
			{
				id: "deepseek",
				env: "DEEPSEEK_API_KEY",
				model: "deepseek-v4-pro",
				console: "https://platform.deepseek.com/api_keys",
			},
		],
	},
	{
		id: "moonshot",
		name: "Moonshot",
		services: [
			{
				id: "moonshotai",
				where: "international",
				host: "api.moonshot.ai",
				env: "MOONSHOT_API_KEY",
				model: "kimi-k3",
				console: "https://platform.moonshot.ai/console/api-keys",
			},
			{
				id: "moonshotai-cn",
				where: "mainland China",
				host: "api.moonshot.cn",
				env: "MOONSHOT_API_KEY",
				model: "kimi-k3",
				console: "https://platform.moonshot.cn/console/api-keys",
			},
			// A third thing under the same brand, and the only one of the three with
			// a variable of its own: the coding subscription rather than the API.
			{
				id: "kimi-coding",
				where: "coding plan",
				host: "api.kimi.com",
				env: "KIMI_API_KEY",
				model: "kimi-for-coding",
				console: null,
			},
		],
	},
	{
		id: "zhipu",
		name: "Z.AI",
		services: [
			{
				id: "zai",
				where: "international",
				host: "api.z.ai",
				env: "ZAI_API_KEY",
				model: "glm-5.2",
				console: "https://z.ai/manage-apikey/apikey-list",
			},
			{
				id: "zai-coding-cn",
				where: "mainland China",
				host: "open.bigmodel.cn",
				env: "ZAI_CODING_CN_API_KEY",
				model: "glm-5.2",
				console: "https://open.bigmodel.cn",
			},
		],
	},
	{
		id: "qwen",
		name: "Qwen",
		services: [
			{
				id: "qwen-token-plan",
				where: "international",
				host: "ap-southeast-1",
				env: "QWEN_TOKEN_PLAN_API_KEY",
				model: "qwen3.7-max",
				console: "https://bailian.console.alibabacloud.com",
			},
			{
				id: "qwen-token-plan-cn",
				where: "mainland China",
				host: "cn-beijing",
				env: "QWEN_TOKEN_PLAN_CN_API_KEY",
				model: "qwen3.7-max",
				console: "https://bailian.console.aliyun.com",
			},
		],
	},
	{
		id: "minimax",
		name: "MiniMax",
		services: [
			{
				id: "minimax",
				where: "international",
				host: "api.minimax.io",
				env: "MINIMAX_API_KEY",
				model: "MiniMax-M3",
				console: "https://platform.minimax.io",
			},
			{
				id: "minimax-cn",
				where: "mainland China",
				host: "api.minimaxi.com",
				env: "MINIMAX_CN_API_KEY",
				model: "MiniMax-M3",
				console: "https://platform.minimaxi.com",
			},
		],
	},
	{
		id: "xiaomi",
		name: "Xiaomi",
		services: [
			{
				id: "xiaomi",
				where: "direct",
				host: "api.xiaomimimo.com",
				env: "XIAOMI_API_KEY",
				model: "mimo-v2.5-pro",
				console: null,
			},
			{
				id: "xiaomi-token-plan-cn",
				where: "plan, mainland China",
				host: "token-plan-cn",
				env: "XIAOMI_TOKEN_PLAN_CN_API_KEY",
				model: "mimo-v2.5-pro",
				console: null,
			},
			{
				id: "xiaomi-token-plan-sgp",
				where: "plan, Singapore",
				host: "token-plan-sgp",
				env: "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
				model: "mimo-v2.5-pro",
				console: null,
			},
			{
				id: "xiaomi-token-plan-ams",
				where: "plan, Amsterdam",
				host: "token-plan-ams",
				env: "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
				model: "mimo-v2.5-pro",
				console: null,
			},
		],
	},
];

/** Where a brand's chosen service is remembered. Only needed when two share a key. */
const choiceVar = (brand) => `BLIT_SERVICE_${brand.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`;

/**
 * Which of a brand's services this key is for.
 *
 * Three answers, in order of how much they know:
 *
 *   chosen      somebody said, and it was written down
 *   configured  exactly one service's variable is set, so the key names itself
 *   ambiguous   the set variable serves more than one service — Moonshot's case,
 *               where `MOONSHOT_API_KEY` configures both endpoints and only the
 *               account holder knows which will answer
 *
 * The third is why this function exists. Left alone it is a provider that
 * appears twice in the picker and answers on one of them, which from the outside
 * is an unexplainable 401.
 */
export function serviceOf(brand) {
	const chosen = process.env[choiceVar(brand.id)];
	const picked = brand.services.find((service) => service.id === chosen);
	if (picked) return { service: picked, ambiguous: false };
	const live = brand.services.filter((service) => process.env[service.env]);
	if (!live.length) return { service: brand.services[0], ambiguous: false };
	const sharing = live.filter((service) => service.env === live[0].env);
	return { service: live[0], ambiguous: sharing.length > 1 };
}

/** Say which service a brand's key is for. Remembered, because pi cannot tell. */
export function setService(brandId, serviceId) {
	const brand = PROVIDERS.find((entry) => entry.id === brandId);
	if (!brand) throw new Error(`unknown provider '${brandId}'`);
	if (!brand.services.some((service) => service.id === serviceId)) {
		throw new Error(`'${brandId}' has no service '${serviceId}'`);
	}
	write(choiceVar(brandId), serviceId);
	process.env[choiceVar(brandId)] = serviceId;
	return keyStatus();
}

/**
 * Every provider this app can be asked for a key for: the brands it offers, each
 * resolved to the one service the key is for, and the endpoints this machine has
 * been told about.
 *
 * Read each time rather than cached — a custom endpoint can be added and a
 * service chosen while the app is running, and a list that was right at import
 * time would not know.
 */
export function offered() {
	return [
		...PROVIDERS.map((brand) => {
			const { service, ambiguous } = serviceOf(brand);
			return {
				id: brand.id,
				name: brand.name,
				// The pi provider this key configures — what the picker and a
				// workspace's `provider` actually name.
				provider: service.id,
				env: service.env,
				model: service.model,
				console: service.console,
				where: service.where ?? null,
				host: service.host ?? null,
				ambiguous,
				custom: false,
				api: undefined,
				baseUrl: undefined,
				services: brand.services.map((entry) => ({
					id: entry.id,
					where: entry.where ?? brand.name,
					host: entry.host ?? null,
					configured: Boolean(process.env[entry.env]),
				})),
				// Endpoints of the same brand that this key also configures as far as
				// pi can tell, and which the picker must therefore not offer: they are
				// a different account's.
				shadowed: brand.services
					.filter((entry) => entry.id !== service.id && entry.env === service.env)
					.map((entry) => entry.id),
			};
		}),
		...customProviders().map((provider) => ({
			id: provider.id,
			provider: provider.id,
			name: provider.name,
			env: keyVar(provider.id),
			model: provider.models[0]?.id ?? null,
			console: null,
			custom: true,
			api: provider.api,
			baseUrl: provider.baseUrl,
			where: null,
			host: null,
			ambiguous: false,
			/** @type {{ id: string, where: string, host: string | null, configured: boolean }[]} */
			services: [],
			/** @type {string[]} */
			shadowed: [],
		})),
	];
}

const find = (id) => offered().find((provider) => provider.id === id);

/** Parse `KEY=value` lines. Same shape `env.ts` accepts, so both read one file. */
function parse(text) {
	const out = new Map();
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq < 0) continue;
		const key = line
			.slice(0, eq)
			.replace(/^export\s+/, "")
			.trim();
		if (!key) continue;
		let value = line.slice(eq + 1).trim();
		const quote = value[0];
		if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length > 1) {
			value = value.slice(1, -1);
		}
		out.set(key, value);
	}
	return out;
}

function readFile() {
	try {
		const file = keysFile();
		return existsSync(file) ? readFileSync(file, "utf8") : "";
	} catch {
		return ""; // an unreadable store means no stored keys, not a dead app
	}
}

/**
 * Put the stored keys into this process's environment.
 *
 * Separate from blit's `loadEnv()`, and called before it, for one reason:
 * `loadEnv()` loads the *nearest* `.env`, walking up from the working
 * directory, and only falls back to `~/.blit/.env` when it finds none. That is
 * right for a CLI run inside one project and wrong for a window holding many —
 * launch this app from a directory that happens to have a `.env` and the keys
 * typed into it would be the ones not loaded.
 *
 * `??=`, so a variable exported in the shell still wins over the file. That is
 * the one case the panel cannot edit, and it says so.
 */
export function loadKeys() {
	for (const [key, value] of parse(readFile())) process.env[key] ??= value;
	// A key file written before the store was renamed spells its keys BLIT_KEY_.
	// The panel reads the current spelling, so give each old one a current name.
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("BLIT_KEY_") && value) process.env[`UMWELT_KEY_${key.slice("BLIT_KEY_".length)}`] ??= value;
	}
}

/** `sk-or-…4f2c`: enough to recognise which key it is, not enough to use it. */
function hint(key) {
	if (key.length <= 8) return "…";
	return `${key.slice(0, 6)}…${key.slice(-4)}`;
}

/**
 * What the page is allowed to know about the keys: which providers are
 * configured, from where, and enough of each key to tell two of them apart.
 *
 * Never the key itself. The renderer has no use for it — every request is made
 * in the main process — and a secret that never crosses the bridge cannot leak
 * through the page.
 *
 * `source` is the interesting field:
 *   "file"  written here, and editable here
 *   "env"   exported in the environment, which wins over the file at every
 *           launch — so editing it here would be a lie
 *   null    no key
 */
export function keyStatus() {
	const stored = parse(readFile());
	return offered().map((provider) => {
		const live = process.env[provider.env];
		const saved = stored.get(provider.env);
		const source = !live ? null : saved && saved === live ? "file" : "env";
		return {
			id: provider.id,
			name: provider.name,
			env: provider.env,
			console: provider.console,
			model: provider.model,
			custom: Boolean(provider.custom),
			// Which of the brand's services this key is for, and what else it could
			// have been. The panel needs both: one to say, one to offer.
			service: provider.provider,
			where: provider.where,
			host: provider.host,
			services: provider.services,
			ambiguous: Boolean(provider.ambiguous) && Boolean(live),
			api: provider.api ? APIS[provider.api]?.label : undefined,
			baseUrl: provider.baseUrl,
			source,
			hint: live ? hint(live) : "",
		};
	});
}

/** Is any provider usable at all? What the empty state asks. */
export function anyKey() {
	return offered().some((provider) => Boolean(process.env[provider.env]));
}

/** A value that survives a round trip through `parse` above. */
function quote(value) {
	return /[\s#'"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

/**
 * Write `VAR=value` into the store, replacing the line if it is already there.
 *
 * Line-wise rather than rewriting the file from a parsed map: this file is
 * hand-editable and somebody's comments and ordering are theirs to keep. A
 * fresh file gets a header saying what it is, because a bare list of secrets in
 * a dotfile should say who put it there.
 */
function write(variable, value) {
	const file = keysFile();
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const existing = readFile();
	const pattern = new RegExp(`^\\s*(export\\s+)?${variable}\\s*=.*$`, "m");
	let next;
	if (value === null) {
		// The newline goes with the line. Left behind, it is a blank line that
		// accumulates one per key anybody ever removed.
		next = existing.replace(new RegExp(`^\\s*(export\\s+)?${variable}\\s*=.*\\n?`, "m"), "");
	} else {
		const line = `${variable}=${quote(value)}`;
		next = pattern.test(existing)
			? existing.replace(pattern, line)
			: `${existing || "# API keys, written by Blit. blit reads this file too.\n"}${existing && !existing.endsWith("\n") ? "\n" : ""}${line}\n`;
	}
	writeFileSync(file, next, { mode: 0o600 });
	// `writeFileSync`'s mode applies only when it creates the file, and this one
	// usually exists already. A file of API keys the rest of the machine can read
	// is worth one syscall to prevent.
	try {
		chmodSync(file, 0o600);
	} catch {
		// A store on a filesystem without modes is still a store.
	}
}

/**
 * Write one variable into the store and into this process.
 *
 * Exported because the store is not only for model providers: a Slack account's
 * token lives in the same file under the same rules, and giving it its own
 * writer would give it its own idea of file permissions.
 */
export function writeKeyVar(name, value) {
	write(name, value);
	if (value === null) delete process.env[name];
	else process.env[name] = value;
}

/** Save a key, and make it true of this process as well as of the file. */
export function setKey(id, key, service) {
	// Which service, before which variable: for a brand whose endpoints share a
	// key the answer cannot be recovered from the key itself, and this is the one
	// moment somebody knows it.
	if (service && PROVIDERS.some((brand) => brand.id === id)) setService(id, service);
	const provider = find(id);
	if (!provider) throw new Error(`unknown provider '${id}'`);
	const value = String(key ?? "").trim();
	if (!value) throw new Error("that is an empty key");
	// A pasted key with a newline in it is a paste that went wrong, and it would
	// be written as a line the file cannot read back.
	if (/[\r\n]/.test(value)) throw new Error("that key has a line break in it");
	write(provider.env, value);
	process.env[provider.env] = value;
	return keyStatus();
}

/** Forget a key: out of the file, and out of this process. */
export function removeKey(id) {
	const provider = find(id);
	if (!provider) throw new Error(`unknown provider '${id}'`);
	write(provider.env, null);
	delete process.env[provider.env];
	// The service it was for goes with it: a remembered choice about a key that is
	// gone is a fact about nothing, and it would outlive the next key.
	if (PROVIDERS.some((brand) => brand.id === id)) {
		write(choiceVar(id), null);
		delete process.env[choiceVar(id)];
	}
	return keyStatus();
}

// -- endpoints this machine has been told about -------------------------------

/**
 * Add a compatible endpoint: your own proxy, a gateway, a box on the network.
 *
 * Everything here is a fact pi cannot guess — what it is called, where it is,
 * which of the three protocols it speaks, what it will answer to — so all of it
 * is asked for, and none of it is inferred from a URL. The definition goes to
 * `~/.blit/providers.json` and the key to `~/.blit/.env` beside every other key;
 * from there it is a provider like any pi ships.
 */
export function addProvider({ name, api, baseUrl, key, models, context, reasoning = false }) {
	const title = String(name ?? "").trim();
	if (!title) throw new Error("give it a name");
	const id = providerId(title);
	if (!id) throw new Error("that name has no letters or digits in it");
	// Against everything, not just the custom ones: an id pi already uses would
	// be registered and then skipped, which is a provider that quietly is not
	// there. Better to say so while somebody is looking at the form.
	if (allModels().getProvider(id)) throw new Error(`'${id}' is taken — pick another name`);

	if (!(api in APIS)) throw new Error(`unknown protocol '${api}'`);
	const url = String(baseUrl ?? "")
		.trim()
		.replace(/\/$/, "");
	if (!/^https?:\/\/.+/.test(url)) throw new Error("the base URL must start with http:// or https://");

	const window = Number(context) || 128_000;
	const ids = [...new Set((models ?? []).map((model) => String(model).trim()).filter(Boolean))];
	if (!ids.length) throw new Error("name at least one model");

	writeCustomProviders([
		...customProviders(),
		{
			id,
			name: title,
			api,
			baseUrl: url,
			models: ids.map((model) => ({
				id: model,
				context: window,
				maxTokens: defaultMaxTokens(window),
				reasoning: Boolean(reasoning),
			})),
		},
	]);
	// The key last: a definition with no key is a provider that shows up asking
	// for one, which is a recoverable state. A key with no definition is litter.
	if (String(key ?? "").trim()) setKey(id, key);
	return keyStatus();
}

/** Forget an endpoint: its definition, and the key that went with it. */
export function removeProvider(id) {
	const provider = customProviders().find((entry) => entry.id === id);
	if (!provider) throw new Error(`no custom provider '${id}'`);
	writeCustomProviders(customProviders().filter((entry) => entry.id !== id));
	write(keyVar(id), null);
	write(legacyKeyVar(id), null);
	delete process.env[keyVar(id)];
	delete process.env[legacyKeyVar(id)];
	return keyStatus();
}

/**
 * Ask an endpoint what it serves.
 *
 * Every one of these protocols has a models endpoint, because the SDKs have a
 * `list()`. It is offered rather than required: a gateway may not implement it,
 * or may not let this key call it, and typing three model ids is not hard —
 * so a failure here is reported and nothing else happens.
 */
export async function probeModels({ api, baseUrl, key }) {
	const shape = APIS[api];
	if (!shape) throw new Error(`unknown protocol '${api}'`);
	const url = String(baseUrl ?? "")
		.trim()
		.replace(/\/$/, "");
	if (!/^https?:\/\/.+/.test(url)) throw new Error("the base URL must start with http:// or https://");
	const response = await fetch(shape.list(url), {
		headers: shape.headers(String(key ?? "").trim()),
		signal: AbortSignal.timeout(10_000),
	});
	if (!response.ok) throw new Error(`${response.status} ${response.statusText || "from the endpoint"}`);
	const body = await response.json();
	// `{ data: [{ id }] }` is what both protocols answer. A gateway that answers
	// a bare array is close enough to read.
	const list = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : [];
	const ids = list
		.map((entry) => (typeof entry === "string" ? entry : entry?.id))
		.filter((id) => typeof id === "string");
	if (!ids.length) throw new Error("the endpoint listed no models");
	return ids.sort((a, b) => a.localeCompare(b));
}
