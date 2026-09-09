/** Which step is being looked at, and the frame that is. */

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * `viewing` alone means the inspect is still in flight. `pick` numbers the
 * requests, so a slow answer to an old click is dropped. A different chat is a
 * different everything: nothing looked at carries over.
 */
export function useFrames(key: string | null) {
	const [viewing, setViewing] = useState<number | null>(null);
	const [replay, setReplay] = useState<BlitInspect | null>(null);
	const [inspecting, setInspecting] = useState<BlitInspect | null>(null);
	const pick = useRef(0);

	/** Back to now: whatever was being looked at is let go of. */
	const leave = useCallback(() => {
		pick.current += 1;
		setViewing(null);
		setReplay(null);
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the chat changes, and only then
	useEffect(() => {
		leave();
		setInspecting(null);
	}, [key]);

	const selectFrame = useCallback(async (step: number | null) => {
		const mine = ++pick.current;
		setViewing(step);
		if (step == null) setReplay(null);
		const view = await window.blit.inspect(step);
		if (mine !== pick.current) return;
		if (step == null) {
			setInspecting((was) => (was && view ? view : was));
			return;
		}
		if (!view || view.live) return;
		setReplay(view);
		setInspecting((was) => (was ? view : was));
	}, []);
	const openInspect = useCallback(async () => {
		const mine = pick.current;
		const view = await window.blit.inspect(viewing);
		if (mine !== pick.current || !view) return;
		setInspecting(view);
	}, [viewing]);
	const closeInspect = useCallback(() => setInspecting(null), []);

	return { viewing, replay, inspecting, selectFrame, openInspect, closeInspect, leave };
}
