/** What this machine can talk to, and as whom: the keys, the accounts, the protocols.
 *
 * No key is ever held here. The page is told which providers are configured,
 * from where, and enough of each key to tell two apart; the main process keeps
 * the rest. Every write answers with the whole status, so the page redraws
 * from what is true rather than from what it just asked for.
 */

import { useCallback, useState } from "react";
import { dropShelf } from "../state.ts";

/** The provider a key was just saved for, so a picker can come back pointed at it. */
export interface Saved {
	provider: string;
	model: string | null;
}

export function useKeys() {
	const [keys, setKeys] = useState<BlitKey[]>([]);
	const [accounts, setAccounts] = useState<BlitSlackAccount[]>([]);
	const [apis, setApis] = useState<BlitApi[]>([]);
	const [note, setNote] = useState("");
	const [saved, setSaved] = useState<Saved | null>(null);

	const load = useCallback(async () => {
		try {
			const [got, slack, protocols] = await Promise.all([
				window.blit.keys(),
				window.blit.slackAccounts(),
				window.blit.apis(),
			]);
			setKeys(got);
			setAccounts(slack);
			setApis(protocols);
			setNote("");
		} catch (error) {
			console.error("keys:", error);
			const why = error instanceof Error ? error.message : String(error);
			setNote(
				/No handler registered/.test(why)
					? "this window is newer than the app running it — quit and reopen Blit"
					: `${why} — quit and reopen Blit`,
			);
		}
	}, []);

	/** A key changed what the app can talk to, so the catalog is stale. */
	const changed = useCallback((result: BlitKeysResult) => {
		setKeys(result.keys);
		setNote(result.ok ? "" : result.error);
		dropShelf();
		return result.ok;
	}, []);

	return {
		keys,
		accounts,
		apis,
		note,
		saved,
		load,
		/** The provider a key was saved for since the last time anybody asked, if any. */
		takeSaved: () => {
			const answer = saved;
			setSaved(null);
			return answer;
		},
		keyed: keys.some((entry) => entry.source),
		async setKey(entry: BlitKey, value: string, service: string | null) {
			const ok = changed(await window.blit.setKey(entry.id, value, service ?? entry.service));
			if (ok) setSaved({ provider: entry.service ?? entry.id, model: entry.model });
			return ok;
		},
		async setService(entry: BlitKey, service: string) {
			changed(await window.blit.setService(entry.id, service));
		},
		async forget(entry: BlitKey) {
			changed(entry.custom ? await window.blit.removeProvider(entry.id) : await window.blit.removeKey(entry.id));
		},
		async addEndpoint(spec: BlitEndpointSpec) {
			const result = await window.blit.addProvider(spec);
			changed(result);
			if (result.ok) {
				const added = result.keys.find((entry) => entry.custom && entry.name === spec.name.trim());
				if (added) setSaved({ provider: added.id, model: added.model });
			}
			return result;
		},
		async addAccount(token: string) {
			const result = await window.blit.addSlackAccount(token);
			if (result.ok) setAccounts(result.accounts);
			return result;
		},
		async removeAccount(id: string) {
			setAccounts((await window.blit.removeSlackAccount(id)).accounts);
		},
	};
}

export type Keys = ReturnType<typeof useKeys>;
