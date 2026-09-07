/** The glyphs the page draws itself: small, stroked, on a 16-unit grid. */

import type { SVGProps } from "react";

type Props = SVGProps<SVGSVGElement>;

export const Close = (p: Props) => (
	<svg viewBox="0 0 16 16" aria-hidden="true" {...p}>
		<path d="M4.7 4.7 11.3 11.3M11.3 4.7 4.7 11.3" />
	</svg>
);
export const Plus = (p: Props) => (
	<svg viewBox="0 0 16 16" aria-hidden="true" {...p}>
		<path d="M8 3.7v8.6M3.7 8h8.6" />
	</svg>
);
export const Gear = (p: Props) => (
	<svg viewBox="0 0 16 16" aria-hidden="true" {...p}>
		<circle cx="8" cy="8" r="2.2" />
		<path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2" />
	</svg>
);
export const Chevron = (p: Props) => (
	<svg viewBox="0 0 16 16" aria-hidden="true" {...p}>
		<path d="M4.5 6.5 8 10l3.5-3.5" />
	</svg>
);
export const Check = (p: Props) => (
	<svg viewBox="0 0 16 16" aria-hidden="true" {...p}>
		<path d="m3 8.5 3.2 3.2L13 5.2" />
	</svg>
);
export const Send = (p: Props) => (
	<svg viewBox="0 0 16 16" aria-hidden="true" {...p}>
		<path d="M8 13V3.6M3.9 7.7 8 3.5l4.1 4.2" />
	</svg>
);
export const Inspect = (p: Props) => (
	<svg viewBox="0 0 16 16" aria-hidden="true" {...p}>
		<rect x="2.4" y="2" width="11.2" height="12" rx="2.2" />
		<path d="M5 5.7h6M5 8h6M5 10.3h4" />
	</svg>
);
export const RailToggle = (p: Props) => (
	<svg viewBox="0 0 16 16" aria-hidden="true" {...p}>
		<rect className="pane" x="2" y="3" width="4.6" height="10" rx="1.4" />
		<rect className="frame-out" x="1.25" y="2.25" width="13.5" height="11.5" rx="2.5" />
		<line x1="6.6" y1="2.6" x2="6.6" y2="13.4" />
	</svg>
);
export const Lock = (p: Props) => (
	<svg viewBox="0 0 12 12" aria-hidden="true" {...p}>
		<rect x="2.4" y="5.3" width="7.2" height="5.2" rx="1.3" />
		<path d="M4.1 5.3V3.9a1.9 1.9 0 0 1 3.8 0v1.4" />
	</svg>
);
