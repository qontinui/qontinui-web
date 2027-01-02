/**
 * console — the primitives every operator/monitoring surface in qontinui-web
 * composes from.
 *
 * **This barrel IS the executable half of the style guide**
 * (`frontend/docs/console-ui-style-guide.md`): a page either composes these or
 * it does not, and "does not" is visible in a diff in a way a prose rule is
 * not. §6.4 of the guide states the rule these enforce — *a new console page
 * adds no new visual vocabulary; it composes primitives, or it extends the
 * guide in the same PR*.
 *
 * Created by plan
 * `2026-08-16-coord-console-ui-unification-pipeline-style.md` Phase 1.
 *
 * | Export | Rule |
 * |---|---|
 * | `HealthStrip` | R1 — health strip first |
 * | `StatCluster` | R1 — the count-cluster form of the same opening |
 * | `RecordRow` | R2, R4 — one record = one line, left-edge accent |
 * | `RecordList` | R2, R5 — one open at a time, honest empty state |
 * | `RecordDetail` | R5 — detail expands in place, fixed section order |
 * | `FilterTabs` | R6 — live counts, and `–`-not-`0` for an unfetched one |
 * | `PageTabs` | R6 — the tabs of a whole page; one select on a phone |
 * | `FilterChips` | R6 — the same strip where the filter is MULTI-select |
 * | `CollapsiblePanel` | R7 — collapses, keeps its signal, unmounts children |
 * | `SearchBox` | §6.4 — one search box: applies once typing settles, follows the address |
 * | `RefreshButton` | §6.4 — a named refresh control that acknowledges only its own click |
 * | `statusRow` atoms | R2, R3, R4 — the badge, the accent, the timestamp |
 * | `attention` | R3 — the severity vocabulary and its palette invariant |
 * | `time` | supports R2 — `relativeTime` / `absoluteTime` |
 * | `useRetainedValue` | R6 — a KEPT value publishes whether the last read replaced it |
 * | `diff` / `DiffTable` | supports R5 — the version diff a detail panel shows |
 * | `GlossaryTerm` | supports R8 — a product term explains itself, from the compiled-in glossary |
 * | `BackendErrorMessage` | supports R3/R8 — a backend refusal with its typed next action, or `unstructured` |
 * | `ShareBar` / `ShareList` / `share` | §6.4 (§3.7) — a part of a whole, and a ranked distribution of parts |
 * | `NAVIGATION_ONLY_PROPS` | supports the presentation lens — a control whose press changes only what is displayed |
 * | `presenterSafetyProps` | supports the presentation lens — one of the presenter's own safety controls, the closed list presentation mode keeps live |
 *
 * These are **presentation only**. Nothing here fetches, polls, or knows a
 * route, and **no module under `console/` that is REACHABLE FROM A ROUTE has
 * any runtime dependency on `components/operations/`** — the only edge from
 * route-reachable code is an `import type` on `prPipeline`, which erases at
 * build time.
 *
 * "Reachable from a route" is the whole clause, not a qualifier bolted on
 * afterwards, because two files under `console/` DO import values from
 * `operations/` and `admin/coord/` and neither is reachable:
 * `attention.test.ts`, the cross-surface palette oracle, and
 * `consoleSurfaces.ts`, the registry it audits. Test files ship nothing; the
 * registry is a `.ts` rather than a test file only because a test cannot
 * import another test's local `const`, and it is deliberately absent from
 * this barrel and imported by nothing but those two tests, so it is
 * tree-shaken out of every bundle. **Do not export it here, and do not
 * import it from a component** — either would make it route-reachable and
 * pull every registered surface's status module into whatever imports
 * `@/components/console`. That is what lets `/admin/coord/*`,
 * `/admin/agent-claims` and `/sessions` share these without
 * sharing a data model, and it is a property to CHECK when adding a
 * primitive, not one to assume: the one import that broke it
 * (`relativeTime`, out of the 730-line merge-train route catalogue) looked
 * completely harmless.
 */

export { HealthStrip } from "./HealthStrip";
export type {
  HealthBadge,
  HealthBadgeTone,
  HealthStripLevel,
  HealthStripProps,
} from "./HealthStrip";

export { StatCluster } from "./StatCluster";
export type { Stat, StatClusterProps, StatTone } from "./StatCluster";

export { RecordRow } from "./RecordRow";
export type { RecordRowProps } from "./RecordRow";

export { RecordDetail } from "./RecordDetail";
export type { RecordDetailProps } from "./RecordDetail";

export { RecordList } from "./RecordList";
export type {
  RecordListBaseProps,
  RecordListExpansion,
  RecordListProps,
  RecordListRenderContext,
} from "./RecordList";

export { FilterTabs } from "./FilterTabs";
export type { FilterTab, FilterTabsProps } from "./FilterTabs";
export { PageTabs } from "./PageTabs";

export { FilterChips } from "./FilterChips";
export type { FilterChipOption, FilterChipsProps } from "./FilterChips";

export { CollapsiblePanel } from "./CollapsiblePanel";

export { SearchBox } from "./SearchBox";
export type { SearchBoxProps } from "./SearchBox";

export { RefreshButton } from "./RefreshButton";
export type { RefreshButtonProps } from "./RefreshButton";

export {
  NAVIGATION_ONLY_ATTRIBUTE,
  NAVIGATION_ONLY_PROPS,
} from "./navigationOnly";

export {
  PRESENTER_SAFETY_ATTRIBUTE,
  PRESENTER_SAFETY_CONTROLS,
  isPresenterSafetyControl,
  presenterSafetyProps,
} from "./presenterSafety";
export type { PresenterSafetyControl } from "./presenterSafety";

export { ShareBar, ShareList, rankShares, shareFraction } from "./ShareBar";
export type { ShareBarProps, ShareListItem, ShareListProps } from "./ShareBar";

export { SHARE_UNKNOWN, share, shareOfFraction } from "./share";

export { GlossaryTerm } from "./GlossaryTerm";
export type { GlossaryTermProps } from "./GlossaryTerm";

export {
  BackendErrorMessage,
  linkableTarget,
  readingOf,
} from "./BackendErrorMessage";
export type { BackendErrorMessageProps } from "./BackendErrorMessage";

export {
  ATTENTION_DOT_CLASS,
  AUTHOR_DOT_RING,
  AUTHOR_GLYPH_KINDS,
  AUTHOR_RED,
  CI_YELLOW,
  INERT,
  RowTime,
  STATUS_BADGE_CLASS,
  StatusBadge,
  UNKNOWN_AMBER,
  WAITING_AMBER,
  rowAccentClass,
  rowAccentProps,
} from "./statusRow";
export type { RowStatus, RowTimeProps, StatusPalette } from "./statusRow";

export { absoluteTime, relativeTime, untilLabel } from "./time";
export type { RelativeTimeOptions } from "./time";

export {
  UNKNOWN_COUNTS_DETAIL,
  isNotFoundError,
  readIsUnknown,
  staleDetail,
} from "./readFailure";

export { createReadSequence } from "./readSequence";
export type { ReadSequence } from "./readSequence";

export { useRetainedValue } from "./useRetainedValue";
export type { RetainedValue } from "./useRetainedValue";

export { diffLines } from "./diff";
export type { DiffLine, DiffResult, DiffStats } from "./diff";

export {
  DIFF_ADDED_COUNT_CLASS,
  DIFF_REMOVED_COUNT_CLASS,
  DiffTable,
} from "./DiffTable";
export type { DiffTableProps } from "./DiffTable";

export {
  ATTENTION_RANK,
  attentionOf,
  escalateAttention,
  paletteDisagreements,
} from "./attention";
export type { Attention, AttentionMap, AuditablePalette } from "./attention";
