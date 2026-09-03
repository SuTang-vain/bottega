/** The key store: the other path a person cannot get past.
 *
 * Everything about a key is invisible until it is wrong — a line written in a
 * shape `env.ts` cannot read back, a file left world-readable, a removal that
 * takes the wrong variable with it — and none of it needs a window to check.
 * So this drives `keys.js` against a temporary home and reads the file back
 * with blit's own loader, which is the reader that has to agree.
 *
 *     node test/keys.mjs
 */

import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadEnv } from "@umwelt/core/env.ts";
import { allModels } from "../../src/models.ts";
import { customProviders } from "../../src/providers.ts";
import {
	addProvider,
	anyKey,
	keyStatus,
	keysFile,
	loadKeys,
	offered,
	PROVIDERS,
	removeKey,
	removeProvider,
	setKey,
	setService,
} from "../main/keys.js";

const dir = mkdtempSync(join(tmpdir(), "blit-keys-"));
// Both, because `keysFile()` prefers `BLIT_HOME` and blit's own `loadEnv` reads
// `HOME`: a test that set one and not the other would be reading one store and
// writing another.
process.env.BLIT_HOME = dir;
process.env.HOME = dir;

const fail = [];
const check = (ok, what) => (ok ? null : fail.push(what));
const of = (id) => keyStatus().find((entry) => entry.id === id);

// Every service offered has to be one pi can actually be asked for, or the key
// goes to a variable nothing reads and a row that can never be satisfied. This
// is the whole risk of keeping a table of somebody else's names.
const catalogue = allModels();
for (const brand of PROVIDERS) {
	check(brand.services.length > 0, `'${brand.id}' offers no service`);
	for (const service of brand.services) {
		check(Boolean(catalogue.getProvider(service.id)), `pi has no provider '${service.id}'`);
		check(Boolean(catalogue.getModel(service.id, service.model)), `'${service.id}' does not serve '${service.model}'`);
		// The variable is pi's, not ours: set it and pi must consider that service
		// configured. A typo here is a key saved where nothing will look for it.
		const before = process.env[service.env];
		process.env[service.env] = "probe";
		check(Boolean(await catalogue.checkAuth(service.id)), `${service.env} does not configure '${service.id}'`);
		if (before === undefined) delete process.env[service.env];
		else process.env[service.env] = before;
	}
	// A brand with two endpoints must say which is which, or the chooser is two
	// identical lines.
	if (brand.services.length > 1) {
		const labels = brand.services.map((service) => service.where);
		check(
			labels.every(Boolean) && new Set(labels).size === labels.length,
			`'${brand.id}' cannot tell its services apart`,
		);
	}
}
// The app is written in one language, and a table of other people's brand and
// market names is the easiest place for that to quietly stop being true.
const plain = (text) => /^[\x20-\x7e]+$/.test(text);
for (const brand of PROVIDERS) {
	check(plain(brand.name), `'${brand.name}' is not in the app's language`);
	// And a brand is one name: "Moonshot · Kimi" beside "api.moonshot.ai" says the
	// same company three times in one row.
	check(!brand.name.includes("·"), `'${brand.name}' is two names`);
	for (const service of brand.services) {
		check(!service.where || plain(service.where), `'${service.where}' is not in the app's language`);
	}
}

// The split is real: at least one brand runs two services from one key variable,
// which is the case the whole service model exists for.
check(
	PROVIDERS.some((brand) => new Set(brand.services.map((service) => service.env)).size < brand.services.length),
	"nothing here shares a key between endpoints — has pi changed?",
);

check(!anyKey(), "a fresh home already has a key");
check(of("openai")?.source === null, "an unconfigured provider is not reported as such");

// Saving one.
setKey("openai", "sk-test-abcdefgh1234");
check(process.env.OPENAI_API_KEY === "sk-test-abcdefgh1234", "the key did not reach this process");
check(of("openai")?.source === "file", `openai came back as ${of("openai")?.source}`);
check(of("openai")?.hint === "sk-tes…1234", `the hint is ${of("openai")?.hint}`);
check(
	!keyStatus().some((entry) => JSON.stringify(entry).includes("abcdefgh")),
	"a whole key is on its way to the page",
);
check(anyKey(), "a saved key does not count as one");

// A file of secrets, at the mode a file of secrets should have.
check(
	(statSync(keysFile()).mode & 0o077) === 0,
	`the store is mode ${(statSync(keysFile()).mode & 0o777).toString(8)}`,
);

// blit's own loader is the reader that matters: the CLI has to see what the app
// wrote, in a process that never called `setKey`.
delete process.env.OPENAI_API_KEY;
loadEnv(dir);
check(process.env.OPENAI_API_KEY === "sk-test-abcdefgh1234", "blit's loader cannot read what the app wrote");

// Replacing goes over the line, rather than adding a second one for the same
// variable — two would leave the earlier key in the file forever.
setKey("openai", "sk-test-second-key-9999");
const text = readFileSync(keysFile(), "utf8");
check(text.match(/^OPENAI_API_KEY=/gm)?.length === 1, "replacing a key left two lines for it");
check(of("openai")?.hint === "sk-tes…9999", "replacing a key did not change what is reported");

// A key exported in the environment wins at every launch, so it must not be
// offered for editing — a Replace button there writes a line nothing reads.
process.env.XAI_API_KEY = "xai-from-the-shell";
check(of("xai")?.source === "env", `a shell variable came back as ${of("xai")?.source}`);

// Removing takes one variable and one line.
setKey("google", "gem-keep-this-one-4444");
removeKey("openai");
check(process.env.OPENAI_API_KEY === undefined, "a removed key is still in this process");
check(of("openai")?.source === null, "a removed key is still reported");
check(of("google")?.source === "file", "removing one key took another with it");
check(!readFileSync(keysFile(), "utf8").includes("OPENAI_API_KEY"), "the removed line is still in the file");
check(!/\n\s*\n\s*\n/.test(readFileSync(keysFile(), "utf8")), "removing a key left the file full of holes");

// What a paste gone wrong looks like. Both would be written as a line the file
// cannot read back, which is a key that silently stops working.
for (const [bad, what] of [
	["   ", "an empty key"],
	["one\ntwo", "a key with a line break"],
]) {
	let threw = false;
	try {
		setKey("deepseek", bad);
	} catch {
		threw = true;
	}
	check(threw, `${what} was accepted`);
}
check(of("deepseek")?.source === null, "a rejected key was stored anyway");

// A hand-written store is somebody's to keep: comments and unrelated lines
// survive a write.
writeFileSync(keysFile(), "# mine\nSOMETHING_ELSE=1\nGEMINI_API_KEY=gem-keep-this-one-4444\n");
setKey("anthropic", "sk-ant-abcdefgh5555");
const after = readFileSync(keysFile(), "utf8");
check(after.includes("# mine") && after.includes("SOMETHING_ELSE=1"), "a write ate the rest of the file");

// And the store is what a new process would read.
delete process.env.ANTHROPIC_API_KEY;
loadKeys();
check(process.env.ANTHROPIC_API_KEY === "sk-ant-abcdefgh5555", "a fresh process would not see the saved key");

// Which of a brand's endpoints a key is for.
//
// Moonshot resolves `moonshotai` and `moonshotai-cn` from one variable and the
// two platforms do not share accounts, so a key alone cannot say which endpoint
// will answer. Left unasked, pi reports both as configured and one of them 401s
// with nothing on screen to explain it.
process.env.MOONSHOT_API_KEY = "sk-moon-abcdefgh1234";
const moonshot = () => keyStatus().find((entry) => entry.id === "moonshot");
check(moonshot()?.ambiguous === true, "a shared key was not flagged as ambiguous");
check(moonshot()?.services.length === 3, `moonshot offers ${moonshot()?.services.length} services`);

setService("moonshot", "moonshotai-cn");
check(moonshot()?.service === "moonshotai-cn", `the choice did not stick: ${moonshot()?.service}`);
check(moonshot()?.ambiguous === false, "a chosen service is still ambiguous");
check(
	readFileSync(keysFile(), "utf8").includes("BLIT_SERVICE_MOONSHOT=moonshotai-cn"),
	"the choice was not written down",
);
// And the endpoint it is not is the one the picker must not offer.
check(
	offered()
		.find((entry) => entry.id === "moonshot")
		?.shadowed.includes("moonshotai"),
	"the endpoint this key cannot reach is still on offer",
);

// A brand whose endpoints have their own variables needs no choice: the key
// names itself.
process.env.MINIMAX_CN_API_KEY = "mm-cn-abcdefgh1234";
const minimax = () => keyStatus().find((entry) => entry.id === "minimax");
check(minimax()?.service === "minimax-cn", `minimax resolved to ${minimax()?.service}`);
check(minimax()?.ambiguous === false, "an unambiguous key was flagged");
check(
	offered().find((entry) => entry.id === "minimax")?.shadowed.length === 0,
	"a distinct-variable sibling was shadowed",
);
// The model a fresh chat would use comes from the service, not the brand.
check(minimax()?.model === "MiniMax-M3", `minimax defaults to ${minimax()?.model}`);

// Removing the key forgets the service too: a choice about a key that is gone
// would outlive it and silently steer the next one.
removeKey("moonshot");
check(!readFileSync(keysFile(), "utf8").includes("BLIT_SERVICE_MOONSHOT"), "the choice outlived the key");
delete process.env.MINIMAX_CN_API_KEY;

// -- endpoints of your own ---------------------------------------------------

// The definition and the key are two files, and both have to land: a provider
// with no key shows up asking for one, a key with no provider is litter.
addProvider({
	name: "My Proxy",
	api: "openai-completions",
	baseUrl: "https://gateway.internal/v1/",
	key: "sk-proxy-abcdefgh1234",
	models: ["gpt-4o", " qwen3-coder ", "gpt-4o"],
	context: 128_000,
});
const mine = of("my-proxy");
check(mine?.custom === true, "the endpoint is not reported as one of yours");
check(mine?.source === "file", `the endpoint's key came back as ${mine?.source}`);
check(mine?.env === "BLIT_KEY_MY_PROXY", `the key went to ${mine?.env}`);
check(mine?.model === "gpt-4o", `it defaults to ${mine?.model}, not the first model named`);
const defined = customProviders().find((entry) => entry.id === "my-proxy");
check(defined?.baseUrl === "https://gateway.internal/v1", `the URL kept its slash: ${defined?.baseUrl}`);
check(defined?.models.length === 2, `two models named twice came out as ${defined?.models.length}`);
check(anyKey(), "an endpoint with a key does not count as a provider you can use");

// It is a provider like any pi ships, which is the whole point.
check(Boolean(allModels().getModel("my-proxy", "gpt-4o")), "the endpoint has no models in the catalog");

// What a half-filled form does. Each of these is a way to define a provider
// that would fail at the first turn instead of at the moment it was described.
for (const [spec, what] of [
	[{ name: "", api: "openai-completions", baseUrl: "https://h/v1", models: ["m"] }, "a nameless endpoint"],
	[{ name: "x", api: "openai-completions", baseUrl: "gateway.internal", models: ["m"] }, "a URL with no scheme"],
	[{ name: "x", api: "openai-completions", baseUrl: "https://h/v1", models: [] }, "an endpoint with no models"],
	[{ name: "x", api: "carrier-pigeon", baseUrl: "https://h/v1", models: ["m"] }, "an unknown protocol"],
	[{ name: "OpenAI", api: "openai-completions", baseUrl: "https://h/v1", models: ["m"] }, "a name pi already uses"],
	[
		{ name: "My proxy", api: "openai-completions", baseUrl: "https://h/v1", models: ["m"] },
		"a name already taken here",
	],
]) {
	let threw = false;
	try {
		addProvider(/** @type {any} */ (spec));
	} catch {
		threw = true;
	}
	check(threw, `${what} was accepted`);
}

// Removing takes the definition and the key together.
removeProvider("my-proxy");
check(!customProviders().length, "the definition outlived its removal");
check(process.env.BLIT_KEY_MY_PROXY === undefined, "the endpoint's key is still in this process");
check(!readFileSync(keysFile(), "utf8").includes("BLIT_KEY_MY_PROXY"), "the endpoint's key is still in the store");
check(!of("my-proxy"), "a removed endpoint is still reported");

console.log(`${PROVIDERS.length} providers offered · store ${keysFile()}`);
console.log(fail.length ? `\nFAIL\n  ${fail.join("\n  ")}` : "\nok");
process.exitCode = fail.length ? 1 : 0;
