/**
 * Page-level navigation. The sub-space drawer uses it to act on its "On this
 * page" answer: a row whose coord tool is askable from Ask the Twin gets a button
 * that opens the Completeness tab with a question about it already typed in;
 * a row read on the Delivery tab gets a button that opens that tab.
 *
 * The "All parts" index uses it to lead to the query catalogue.
 *
 * The drawer is rendered by both the matrix and the Lifecycle view, so the
 * page provides these actions through context rather than props. Without a
 * provider (a component rendered on its own, as in its unit tests) the
 * context is `null`, and neither shows its action buttons.
 */

import { createContext, useContext } from "react";
import { partName } from "./twin-aspects";
import type { ResolvedSubspace } from "./types";

/** The Explorer's tabs, by their `TabsTrigger` value. */
export type TwinTab =
  | "twin-map"
  | "completeness"
  | "lifecycle"
  | "delivery"
  | "ui-bridge";

/** The tab the Explorer opens on: the Twin map (plan `2026-10-23-console-presentation-spaces` Phase 5). */
export const DEFAULT_TWIN_TAB: TwinTab = "twin-map";

export interface TwinNavigation {
  /** Open the Completeness tab with `question` typed into Ask the Twin. */
  askTheTwin: (question: string) => void;
  /** Switch the Explorer to `tab`, and move the focus to it. */
  openTab: (tab: TwinTab) => void;
  /** Open the Completeness tab with the query catalogue in view and focused. */
  openCatalogue: () => void;
}

export const TwinNavigationContext = createContext<TwinNavigation | null>(null);

export function useTwinNavigation(): TwinNavigation | null {
  return useContext(TwinNavigationContext);
}

/**
 * The question the drawer pre-fills for a row: names the sub-space and the
 * coord tool that answers it, and asks for the envelope the twin preamble
 * already requires. The operator can edit it before asking.
 */
export function askTheTwinQuestion(
  row: Pick<ResolvedSubspace, "id" | "symbol" | "coord_query_tool">
): string {
  const name = partName(row.id);
  const tool = row.coord_query_tool ? ` Use ${row.coord_query_tool}.` : "";
  return (
    `What does the ${name} sub-space (${row.symbol}) observe right now?${tool}` +
    " Report its coverage, credibility and staleness."
  );
}
