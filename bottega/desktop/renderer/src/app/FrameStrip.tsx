/** The steps a chat has taken, one button each, and `now`. */

import { useEffect, useRef } from "react";

export function FrameStrip({
	steps,
	selected,
	onSelect,
	className = "frames",
}: {
	steps: number[];
	selected: number | null;
	onSelect: (step: number | null) => void;
	className?: string;
}) {
	const bar = useRef<HTMLDivElement>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: scrolls the chosen step into view when it changes
	useEffect(() => {
		bar.current?.querySelector(".on")?.scrollIntoView({ inline: "center", block: "nearest" });
	}, [selected, steps.length]);
	if (!steps.length) return null;
	return (
		<div className={className} ref={bar}>
			{steps.map((n) => (
				<button
					type="button"
					key={n}
					className={selected === n ? "doc-step on" : "doc-step"}
					title={`Step ${n}`}
					onClick={() => onSelect(n)}
				>
					{n}
				</button>
			))}
			<button
				type="button"
				className={selected == null ? "doc-step on live" : "doc-step live"}
				title="The live screen"
				onClick={() => onSelect(null)}
			>
				now
			</button>
		</div>
	);
}
