/** Which account a session speaks as, and where its token is kept.
 *
 * One place, because three sides have to agree on it exactly: the adapter that
 * reads the token, the CLI that names an identity, and the desktop that has to
 * *offer* the names it can find. A convention spelled out three times is a
 * convention that drifts, and the way it drifts is that the app looks in one
 * variable while the key dialog writes another.
 *
 * The split is the one `provider` already uses: the session's config names the
 * account, and the secret lives in `~/.blit/.env` under `keyVar()`. So adding a
 * Slack workspace is the same act as adding a model provider, in the same file,
 * through the same key store.
 */

import { keyVar } from "../../env.ts";
import type { Workspace } from "../../workspace.ts";

/** An id from what a person typed, in the shape an account name must be. */
export function accountId(name: string): string {
	return name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
}

/** Where one account's secret lives. */
export function tokenVar(name: string): string {
	return keyVar(`slack-${accountId(name)}`);
}

/** The account this session speaks as for one app, if it named one. */
export function accountFor(at: Workspace, app: string): string {
	return at.data.config.accounts?.[app]?.trim() ?? "";
}

/**
 * The accounts this machine has a token for.
 *
 * Discovered rather than listed. There is no catalog of Slack workspaces the way
 * pi has a catalog of providers — an account exists exactly when somebody has
 * put a token under its name — so the only honest answer to "what can this
 * session speak as" is to read what is there. Without it a desktop cannot fill
 * a picker, and a per-session identity nobody can pick is a setting that does
 * not exist.
 */
export function knownAccounts(): string[] {
	const prefix = keyVar("slack-");
	return Object.keys(process.env)
		.filter((name) => name.startsWith(prefix) && process.env[name])
		.map((name) => name.slice(prefix.length).toLowerCase().replace(/_/g, "-"))
		.sort();
}
