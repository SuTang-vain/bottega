/** The board, for a person: the tracker's window on the agent's screen, and its panel on the person's.
 *
 * The panel is here because the list lives in this app: this is the only
 * place a person can reach it, so it has to be reachable.
 */

import { Panel, Window } from "@bottega/tracker/view.tsx";
import type { AppView } from "@bottega/ui/view.ts";
import { type BoardData, isBoardData } from "./shape.ts";
import "./view.css";

export const view: AppView<BoardData> = { is: isBoardData, Window, Panel };
