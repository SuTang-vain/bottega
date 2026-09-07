/** Slack accounts: the workspaces this machine can speak into, and as whom.
 *
 * A Slack account is not a provider, but it is kept exactly like one: the
 * session's config names it and `~/.blit/.env` holds the token, under the same
 * `keyVar()` every model key uses. So there is still one key store, one file,
 * one set of permissions — adding a Slack workspace is the same act as adding a
 * model provider, which is the point.
 *
 * The name is *derived*, not asked for. A person pasting a token has no idea
 * what to call it, and a name they invent is a name that will not match what
 * Slack calls the workspace. `auth.test` answers with the team, so the paste
 * verifies the token and names the account in one round trip — and a token that
 * does not work is refused at the moment it is pasted rather than discovered on
 * the first `list`, three screens later.
 */

import { accountId, knownAccounts, tokenVar } from "@umwelt/channels/accounts.ts";
import { blitStore } from "../../src/store.ts";
import { writeKeyVar } from "./keys.js";

/** Ask Slack who this token is. Throws with Slack's own word for the refusal. */
export async function identify(token) {
	const value = String(token ?? "").trim();
	if (!value) throw new Error("that is an empty token");
	if (/[\r\n]/.test(value)) throw new Error("that token has a line break in it");
	const answer = await fetch("https://slack.com/api/auth.test", {
		headers: { Authorization: `Bearer ${value}` },
	}).then((response) => response.json());
	if (!answer.ok) throw new Error(`slack refused it: ${answer.error ?? "unknown"}`);
	return {
		team: String(answer.team ?? "slack"),
		user: String(answer.user ?? ""),
		id: accountId(String(answer.team ?? "slack")),
	};
}

/** Verify a token, then keep it under the name Slack gave its workspace. */
export async function addAccount(token) {
	const who = await identify(token);
	writeKeyVar(tokenVar(who.id), String(token).trim());
	return { ...who, accounts: accounts() };
}

export function removeAccount(name) {
	writeKeyVar(tokenVar(name), null);
	return accounts();
}

/** What a new chat can be offered. Discovered from the store, never a fixed list. */
export function accounts() {
	return knownAccounts(blitStore()).map((id) => ({ id, env: tokenVar(id) }));
}
