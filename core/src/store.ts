/** Where a runtime keeps sessions, and how it answers for secrets.
 *
 * Core owns no directory and reads no environment. A runtime hands every
 * workspace a `Store`: the root its sessions are written under, and a way to
 * ask for a secret by id. blit's store is `~/.blit` with a key file beside the
 * sessions; a bench container's is a scratch directory with the secrets in
 * its environment; a host harness's is wherever that harness keeps things.
 *
 * What core does fix is the spelling of a secret when it travels as an
 * environment variable — `UMWELT_KEY_<ID>` — because that is the one form an
 * app and any runtime have to agree on for a container to be configured.
 */

/** A runtime's store, given to every workspace it creates or opens. */
export interface Store {
	/** Sessions live under `<root>/projects/<project slug>/<session id>/`. */
	root: string;
	/** A secret by id — `slack-t0123`, `my-proxy` — or nothing. */
	secret(id: string): string | undefined;
	/** The ids of every secret whose id starts with a prefix, lower-case and dash-separated. */
	secrets(prefix: string): string[];
}

export const KEY_PREFIX = "UMWELT_KEY_";

function keySuffix(id: string): string {
	return id.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

/** The environment variable a secret travels in: `my-proxy` → `UMWELT_KEY_MY_PROXY`. */
export function keyVar(id: string): string {
	return `${KEY_PREFIX}${keySuffix(id)}`;
}

/**
 * A store whose secrets are the process environment. What a container, a CI
 * job or a test has; also what a runtime that loads its own key file into the
 * environment ends up with.
 */
export function envStore(root: string, env: NodeJS.ProcessEnv = process.env): Store {
	return {
		root,
		secret: (id) => env[keyVar(id)] || undefined,
		secrets(prefix) {
			const head = keyVar(prefix);
			const ids = new Set<string>();
			for (const name of Object.keys(env)) {
				if (name.startsWith(head) && env[name]) ids.add(name.slice(head.length).toLowerCase().replace(/_/g, "-"));
			}
			return [...ids];
		},
	};
}
