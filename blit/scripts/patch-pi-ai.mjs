/**
 * Let a text block carry its own cache breakpoint.
 *
 * Anthropic's cache is prefix-only and checked at breakpoints, and pi-ai places
 * exactly three: the system prompt, the last tool definition, and the last text
 * block of the last message. For a conversation that grows by appending, the
 * third one lands where the next request's prefix ends, which is why Claude Code
 * reuses 97% of its input without doing anything clever.
 *
 * viewport's context is not a conversation. Every turn is one screen that
 * replaces the last, so the useful boundary is *inside* that screen — after the
 * windows that did not change. Making that boundary stable took a week's worth of
 * render work and moved the byte-identical prefix from 15% to 64% of the screen,
 * and it bought exactly nothing: the cache is only checked where a breakpoint is,
 * and there was no breakpoint there. Measured across two full 23-task runs, the
 * hit rate stayed at 39% either way.
 *
 * Anthropic allows four breakpoints and pi-ai uses three, so the fix is to let
 * the caller place the fourth. This patches the OpenAI-completions converter to
 * carry a `cacheControl` flag from a text block through to `cache_control` on the
 * wire, instead of rebuilding the block and dropping it.
 *
 * It is a patch rather than a fork because it is eight lines and reverts cleanly,
 * and because the un-patched behaviour is the current behaviour: without it the
 * flag is ignored and nothing breaks. Run after `npm install`:
 *
 *     node scripts/patch-pi-ai.mjs
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const TARGET = join(HERE, "..", "node_modules", "@earendil-works", "pi-ai", "dist", "api", "openai-completions.js");
const MARK = "/* viewport: honour per-block cacheControl */";
const MARK2 = "/* viewport: an explicit breakpoint wins over the automatic one */";

// The converter rebuilds every user text part, which is where the flag is lost.
const FROM = `                const content = msg.content.map((item) => {
                    if (item.type === "text") {
                        return {
                            type: "text",`;
const TO = `                const content = msg.content.map((item) => {
                    if (item.type === "text") {
                        ${MARK}
                        if (item.cacheControl) {
                            return {
                                type: "text",
                                text: sanitizeSurrogates(item.text),
                                cache_control: { type: "ephemeral" },
                            };
                        }
                        return {
                            type: "text",`;

// The automatic breakpoint walks the last user message backwards and lands on the
// last text block — which, once the screen is split at its stable prefix, is the
// *volatile tail*. Anthropic then writes a cache entry ending there on every
// step, and the next step's tail is different, so it is read exactly zero times.
// A write costs 12.5x a read and 1.25x sending the tokens uncached, so marking a
// tail is a loss under every arithmetic. Measured over 486 long-run steps it was
// 5,980 tokens written per step against a 3,984-token screen, and 71% of the bill.
const AUTO_FROM = `function addCacheControlToTextContent(message, cacheControl) {`;
const AUTO_TO = `function addCacheControlToTextContent(message, cacheControl) {
    ${MARK2}
    if (Array.isArray(message.content) && message.content.some((part) => part?.cache_control)) {
        return true;
    }`;

function main() {
	let source;
	try {
		source = readFileSync(TARGET, "utf8");
	} catch {
		console.error(`pi-ai not installed at ${TARGET} — run npm install first`);
		process.exit(1);
	}

	// Two independent patches, each guarded by its own marker. A reinstall reverts
	// both and an earlier build of this script applied only the first, so "already
	// patched" has to be answered per patch rather than for the file.
	const patches = [
		{ mark: MARK, from: FROM, to: TO, what: "pi-ai's user-message converter" },
		{ mark: MARK2, from: AUTO_FROM, to: AUTO_TO, what: "pi-ai's automatic breakpoint helper" },
	];
	let applied = 0;
	for (const patch of patches) {
		if (source.includes(patch.mark)) continue;
		if (!source.includes(patch.from)) {
			// Fail loudly rather than half-applying: a silent miss would look like the
			// cache simply not helping, which is the exact symptom this fixes.
			console.error(`${patch.what} does not look the way this patch expects.\n` +
				"Check dist/api/openai-completions.js — the shape changed, and the patch must be re-derived.");
			process.exit(1);
		}
		source = source.replace(patch.from, patch.to);
		applied += 1;
	}
	if (!applied) {
		console.log("already patched");
		return;
	}
	writeFileSync(TARGET, source);
	console.log(`patched ${TARGET} (${applied} of ${patches.length})`);
}

main();
