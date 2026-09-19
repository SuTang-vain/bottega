/** What this machine can talk to: the keys, and the protocols an endpoint can speak.
 *
 * No key is ever held here. The page is told which providers are configured,
 * from where, and enough of each key to tell two apart; the main process keeps
 * the rest. Every write answers with the whole status, so the page redraws
 * from what is true rather than from what it just asked for.
 */

import { useCallback, useMemo, useState } from "react";
import { refreshShelf } from "../state.ts";

/** The provider a key was just saved for, so a picker can come back pointed at it. */
export interface Saved {
	provider: string;
	model: string | null;
}

export function useKeys() {
	const [keys, setKeys] = useState<BottegaKey[]>([]);
	const [apis, setApis] = useState<BottegaApi[]>([]);
	const [note, setNote] = useState("");
	const [saved, setSaved] = useState<Saved | null>(null);

	const load = useCallback(async () => {
		try {
			const [got, protocols] = await Promise.all([window.bottega.keys(), window.bottega.apis()]);
			setKeys(got);
			setApis(protocols);
			setNote("");
		} catch (error) {
			console.error("keys:", error);
			const why = error instanceof Error ? error.message : String(error);
			setNote(
				/No handler registered/.test(why)
					? "this window is newer than the app running it — quit and reopen Bottega"
					: `${why} — quit and reopen Bottega`,
			);
		}
	}, []);

	/** A key changed what the app can talk to, so the catalog is asked again. */
	const changed = useCallback((result: BottegaKeysResult) => {
		setKeys(result.keys);
		setNote(result.ok ? "" : result.error);
		void refreshShelf();
		return result.ok;
	}, []);

	// One object for as long as nothing in it changed: the settings page is
	// handed this on every redraw of the page, and must not redraw for that.
	return useMemo(
		() => ({
			keys,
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
			async setKey(entry: BottegaKey, value: string, service: string | null) {
				const ok = changed(await window.bottega.setKey(entry.id, value, service ?? entry.service));
				if (ok) setSaved({ provider: entry.service ?? entry.id, model: entry.model });
				return ok;
			},
			async setService(entry: BottegaKey, service: string) {
				changed(await window.bottega.setService(entry.id, service));
			},
			async forget(entry: BottegaKey) {
				changed(
					entry.custom ? await window.bottega.removeProvider(entry.id) : await window.bottega.removeKey(entry.id),
				);
			},
			async addEndpoint(spec: BottegaEndpointSpec) {
				const result = await window.bottega.addProvider(spec);
				changed(result);
				if (result.ok) {
					const added = result.keys.find((entry) => entry.custom && entry.name === spec.name.trim());
					if (added) setSaved({ provider: added.id, model: added.model });
				}
				return result;
			},
		}),
		[keys, apis, note, saved, load, changed],
	);
}

export type Keys = ReturnType<typeof useKeys>;
