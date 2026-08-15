/** Starting a chat, which is the one path a person cannot get past.
 *
 * This existed and was not tested, and it broke: a helper lost an import, the
 * app still launched, every open chat still worked, and only `＋` was dead. The
 * wire-format test could not see it because a new workspace is made before any
 * of that runs.
 *
 *     node test/newchat.mjs
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolsFor } from "../../blit/src/actions.ts";
import { systemPrompt } from "../../blit/src/prompt.ts";
import { estimateTokens } from "../../blit/src/render.ts";
import { createWorkspace, DEFAULT_CONTEXT, screenFor } from "../src/main/workspaces.js";

const dir = mkdtempSync(join(tmpdir(), "blit-newchat-"));
// The store goes with it, so a test run leaves nothing in anybody's `~/.blit`.
process.env.BLIT_HOME = dir;
// Making a workspace picks a provider by looking for a key, and never uses it —
// nothing here talks to anything. Without this the test would only run on a
// machine that happens to be configured, which is the opposite of a test.
process.env.OPENROUTER_API_KEY ??= "not-a-real-key";

const fail = [];
const check = (ok, what) => (ok ? null : fail.push(what));
const overheadFor = (config) =>
	estimateTokens(systemPrompt(config.apps, config.instructions ?? undefined)) +
	estimateTokens(JSON.stringify(toolsFor(config.apps)));

// What `＋` does with nothing chosen.
const plain = await createWorkspace(dir);
check(plain.data.config.contextBudget === DEFAULT_CONTEXT, `default context is ${plain.data.config.contextBudget}`);
check(plain.data.viewport.budget > 0, "a fresh workspace has no screen budget");
// A catalogued model needs nothing held back: what the reply costs is charged
// against the model's own window, not against the screen.
check(
	plain.data.viewport.budget === DEFAULT_CONTEXT - overheadFor(plain.data.config),
	`a ${DEFAULT_CONTEXT / 1000}k default should buy ${DEFAULT_CONTEXT - overheadFor(plain.data.config)}, not ${plain.data.viewport.budget}`,
);
check(plain.windows.some((win) => win.app === "chat"), "a chat you cannot speak in");

// What `＋` does with the dialog filled in.
const chosen = await createWorkspace(dir, {
	provider: "faux",
	model: "faux",
	contextBudget: 32_000,
	thinking: "high",
});
const config = chosen.data.config;
check(config.provider === "faux" && config.model === "faux", `model came out as ${config.provider}/${config.model}`);
check(config.contextBudget === 32_000, `context came out as ${config.contextBudget}`);
check(config.thinking === "high", `thinking came out as ${config.thinking}`);
check(chosen.data.viewport.budget === screenFor(config), "the screen budget is not what the configuration affords");
check(chosen.data.viewport.budget < 32_000, "the screen swallowed the whole context, overhead and all");

// The two are different sessions in the same project, not one reused.
check(plain.name !== chosen.name, "two new chats got the same session");

console.log(
	`default ${DEFAULT_CONTEXT / 1000}k → screen ${plain.data.viewport.budget}, ` +
		`chosen 32k → screen ${chosen.data.viewport.budget} ` +
		`(overhead ~${overheadFor(config)})`,
);
console.log(fail.length ? `\nFAIL\n  ${fail.join("\n  ")}` : "\nok");
process.exitCode = fail.length ? 1 : 0;
