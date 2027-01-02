"use client";

/**
 * RecordRow — one record, one line, click to expand.
 *
 * **Enforces R2 ("one record = one line") and R4 ("left-edge accent, not a
 * coloured row").** See `frontend/docs/console-ui-style-guide.md` §2 R2/R4 and
 * §3.2.
 *
 * Generalised out of `MergePipeline.tsx`'s `PipelineRowDisplay` by plan
 * `2026-08-16-coord-console-ui-unification-pipeline-style.md` Phase 1. The
 * slot ORDER is the rule and it is fixed here rather than left to each caller:
 *
 *   identity badge (mono) → label (truncating, `grow basis-48`) → status
 *   badge → reason (shown from a 45rem ROW, truncating) → time → chevron
 *
 * The root is an inline-size query container named `record-row`, so the
 * reason answers to the row's own width, never the viewport's: a console in a
 * narrowed column (beside the sidebar, a split pane, a dialog) keeps its label
 * rather than handing that width to the reason. The label holds a 12rem floor
 * beside the reason (its flex basis, with the reason the item that shrinks
 * first). Containment also means a content-sized parent collapses the row —
 * give it `w-full` or `flex-1 min-w-0` there — and an unnamed container query
 * in any slot binds to the row.
 *
 * From a 36rem row up, overflow is truncation with a `title`, never wrapping —
 * a wrapped row is what makes a list unscannable, and it is the single easiest
 * thing to get wrong when a page grows a field.
 *
 * **Below 36rem (a phone) the row stacks.** Beside a badge, a status and a time
 * the label has no width left there, so it takes the first line, beside the
 * chevron, and up to two lines of text; identity, status and time follow on
 * the line below and wrap instead of being cut. Only the visual order changes:
 * the DOM keeps the slot order above. A page does not build its own phone
 * layout for a row, though a label that sets its own line limit keeps it
 * (notifications three, session names one). Where the identity IS the name and
 * the label is a constant or a count, `identityIsName` keeps the slot order
 * there instead, so rows do not all start with the same words.
 *
 * `status` and `time` are ReactNode SLOTS rather than typed data, deliberately:
 * each surface renders its own `<StatusBadge status palette={…}>` from
 * `./statusRow`, so the row primitive never needs to know a surface's kind
 * union or own a palette. R4's accent is NOT a slot, though — the row takes an
 * `attention` and derives the border from it (see that prop's doc for why it
 * is one prop and not two), which keeps the row body neutral and is what keeps
 * 40 rows readable when 6 are red.
 *
 * The whole line is ONE `<button>`: R5's "clicking the row expands it" has to
 * be reachable by keyboard, and a div with an onClick is not.
 */

import { createContext, useContext, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Attention } from "./attention";
import { rowAccentClass } from "./statusRow";

/**
 * The key the enclosing `<RecordList>` keyed this row on, or `null` when the
 * row is rendered outside one.
 *
 * `<RecordList>` provides it; `<RecordRow>` reads it. Nothing else should.
 */
export const RecordRowKeyContext = createContext<string | null>(null);

/**
 * The stacked layout of a row under 36rem; see the module doc. `max-w-full`
 * with the wrapping badges is what keeps a slot wider than the row whole: a
 * `<Badge>` is `nowrap` and clips by default.
 */
const NARROW_LINE = [
  "@max-[36rem]/record-row:flex-wrap",
  "@max-[36rem]/record-row:gap-y-1",
  "@max-[36rem]/record-row:[&>*]:max-w-full",
  "@max-[36rem]/record-row:[&>*]:flex-wrap",
  "@max-[36rem]/record-row:[&_[data-slot=badge]]:max-w-full",
  "@max-[36rem]/record-row:[&_[data-slot=badge]]:whitespace-normal",
  "@max-[36rem]/record-row:[&_[data-slot=badge]]:[overflow-wrap:anywhere]",
].join(" ");

/**
 * `2rem` leaves the chevron and its gap their place on the label's line. The
 * child cap keeps an `inline-flex` label inside it, so its parts can truncate.
 */
const NARROW_WHOLE_LABEL = [
  "@max-[36rem]/record-row:order-first",
  "@max-[36rem]/record-row:basis-[calc(100%-2rem)]",
  "@max-[36rem]/record-row:whitespace-normal",
  "@max-[36rem]/record-row:[overflow-wrap:anywhere]",
  "@max-[36rem]/record-row:[&>*]:max-w-full",
].join(" ");
const NARROW_LABEL = `${NARROW_WHOLE_LABEL} @max-[36rem]/record-row:line-clamp-2`;

/**
 * The same three, for a row whose identity is its name (`identityIsName`): the
 * slots flow in their own order, the label whole, and the chevron holds the
 * corner so the flow cannot push it to another line.
 */
const NARROW_NAMED_LINE =
  "@max-[36rem]/record-row:relative @max-[36rem]/record-row:pr-9";
const NARROW_NAMED_LABEL = [
  "@max-[36rem]/record-row:grow-0",
  "@max-[36rem]/record-row:basis-auto",
  "@max-[36rem]/record-row:overflow-visible",
  "@max-[36rem]/record-row:whitespace-normal",
  "@max-[36rem]/record-row:[overflow-wrap:anywhere]",
  "@max-[36rem]/record-row:[&>*]:max-w-full",
  "@max-[36rem]/record-row:[&>*]:flex-wrap",
].join(" ");
const NARROW_CHEVRON = "@max-[36rem]/record-row:-order-1";
const NARROW_NAMED_CHEVRON =
  "@max-[36rem]/record-row:absolute @max-[36rem]/record-row:right-3 @max-[36rem]/record-row:top-3";

export interface RecordRowProps {
  /**
   * Mono identity chip: `repo#123`, a worktree name, a drive letter. It must
   * say what it is ("blocked 34d"); a bare date or number does not. Left out,
   * the row starts with its label.
   */
  identity?: ReactNode;
  /**
   * The identity is what tells this row from the next, and the label is a
   * constant, a count or figures: a repository beside "GitHub-hosted CI". On a
   * row under 36rem the identity then comes first. Wider rows do not change.
   */
  identityIsName?: boolean;
  /**
   * The primary label. Truncates (after two lines on a row under 36rem, and
   * not at all there with `identityIsName`);
   * supply a `title` inside if it can overflow.
   */
  label: ReactNode;
  /** The status badge element, e.g. `<StatusBadge status palette />`. */
  status?: ReactNode;
  /**
   * Brief "why", shown inline once the ROW is 45rem wide (capped at 22ch, and
   * at 40ch from a 53rem row) and hidden while expanded (the detail panel
   * carries it in full). It gives up width before the label goes under its
   * 12rem floor. The status badge's own `title` is what answers "why?" on the
   * rows where this is dropped.
   */
  reason?: string;
  /** The timestamp element, e.g. `<RowTime at verb />`. */
  time?: ReactNode;
  /**
   * Who must act on this row — R4's left-edge accent AND its machine-readable
   * twin, from one prop.
   *
   * **It replaced a separate `accent: string`, and that is the point.** The
   * colour is the operator's channel; `data-attention` is the same fact in a
   * channel a stylesheet rule, a spec selector or a `/visual-audit` assertion
   * can address. Two props meant every caller wrote the fact twice —
   * `accent={rowAccentClass(status)} attention={status.attention}` — and both
   * ways of getting that wrong are SILENT: pass the accent and forget the
   * attribute and Phase 4's `[data-attention="author"]` rule selects nothing
   * and reports PASS; derive them from different statuses and the rule passes
   * while the DOM misreports which rows need action. Deriving the class here
   * makes both unrepresentable, which is what `rowAccentProps` does for the
   * plain elements that are not `<RecordRow>`s.
   *
   * Optional, and ABSENT rather than `"none"` when the caller omits it: "this
   * row is calm" and "this surface does not classify rows" are different
   * claims, and an audit that cannot tell them apart reads the second as the
   * first.
   */
  attention?: Attention;
  expanded: boolean;
  onToggle: () => void;
  /**
   * The detail panel, rendered BELOW the row and only while expanded. Normally
   * a `<RecordDetail>`, which shares this row's border (`border-t-0
   * rounded-b-md`) so the two read as one object.
   */
  children?: ReactNode;
  /**
   * Written to `data-row-key` — the row's stable identity for e2e/specs.
   *
   * **Inside a `<RecordList>` this is IGNORED, and that is the point.** The
   * list already computed the row's identity, via `itemKey`, and keys both the
   * React reconciliation and the one-open-at-a-time expansion on it. A row
   * deriving a second identity from the same record cannot be more right than
   * the list, and can be — was — wrong: on four surfaces the two expressions
   * disagreed, so `data-row-key` named something no expansion state ever used.
   * `/trees` disagreed totally (`device_id:repo` against `repo:primary_path`),
   * `/alerts` in exactly the collision-prone fallback the index suffix exists
   * for, `/releases` and `/agents` in one leg of their `??` chains each.
   *
   * So the list wins where there is a list, and this prop is the source only
   * where there is not — `PlanLibraryList`'s hand-rolled `.map` on
   * `/admin/coord/plan-library/artifacts` (its expansion
   * has two anchors, so it deliberately owns no list) and the agent-detail log
   * feed. Keep supplying it: it is what those surfaces, and a standalone
   * render in a unit test, have.
   *
   * **Thirteen rows inside lists still pass it, and that is not an oversight
   * to tidy away.** Every one of the thirteen AGREES with its list's
   * `itemKey` — checked, one by one — so the prop is inert there rather than
   * wrong, and it is the row's only identity if anyone renders it standalone,
   * which two unit tests already do (`GapRow.test.tsx`, `PlanRow.test.tsx`).
   * The three that were DELETED are exactly the three that disagreed and are
   * list-only, where a dead expression stating a different identity is worse
   * than none. The rule, then, is not "no row passes `rowKey`" — it is *a row
   * may pass it, and the list overrides it*, which is what makes the
   * disagreement unreachable without a fourteen-file sweep.
   */
  rowKey?: string;
  /**
   * Show the whole label once the row is open. A closed row cuts it to its
   * line; pass this where nothing in the opened part repeats it, so that
   * opening the row is how a long one is read.
   */
  labelWrapsWhenOpen?: boolean;
  className?: string;
  "data-testid"?: string;
  /** Testid for the inline reason. Defaults to the pipeline's `row-reason`. */
  reasonTestId?: string;
}

export function RecordRow({
  identity,
  identityIsName = false,
  label,
  status,
  reason,
  time,
  attention,
  expanded,
  onToggle,
  children,
  rowKey,
  className,
  labelWrapsWhenOpen = false,
  "data-testid": testId,
  reasonTestId = "row-reason",
}: RecordRowProps) {
  const whole = labelWrapsWhenOpen && expanded;
  const Chevron = expanded ? ChevronDown : ChevronRight;
  // The list's key wins over the prop — see `rowKey`'s doc. `null` is the
  // context default and means "no enclosing list", so the prop is the only
  // source there. `??` rather than `||` so that `null` is the ONLY thing that
  // falls through: with `||`, a list that keyed a row on `""` would silently
  // hand the decision back to the row's own prop, re-opening the disagreement
  // this context closes. (An empty key still renders an empty attribute, which
  // `primitives.test.tsx` treats as a hazard — but that is the LIST's bug to
  // fix in its `itemKey`, and it should surface there rather than be papered
  // over here.)
  const listKey = useContext(RecordRowKeyContext);
  const resolvedRowKey = listKey ?? rowKey;
  return (
    <div
      data-testid={testId}
      data-row-key={resolvedRowKey}
      // `@container/record-row`: the row is its own NAMED query container, so
      // the reason's thresholds below read the row's width, not the viewport's.
      className={["@container/record-row", className].filter(Boolean).join(" ")}
    >
      <button
        type="button"
        onClick={onToggle}
        // `data-console-row` marks THE row line — the element that owns the
        // padding, the font size and the accent — so a style rule keyed on
        // `[data-console-row]` selects the thing §5's density budget is about
        // rather than the wrapper around it. `text-sm` is added here to make
        // the row's own font size explicit rather than inherited: it is what
        // the label already renders at, and every other child sets its own
        // size, so this is visually inert and turns an inherited value into a
        // stated one.
        data-console-row=""
        data-attention={attention}
        className={[
          "w-full flex items-center gap-3 px-3 py-2 text-sm border border-border rounded-md bg-card/30 hover:bg-accent/60 transition-colors text-left",
          NARROW_LINE,
          identityIsName ? NARROW_NAMED_LINE : "",
          attention ? rowAccentClass({ attention }) : "",
          expanded ? "rounded-b-none bg-accent/60" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        aria-expanded={expanded}
      >
        {identity !== undefined && identity !== null && (
          <Badge variant="outline" className="font-mono text-xs shrink-0">
            {identity}
          </Badge>
        )}
        <span
          className={`min-w-0 grow basis-48 ${whole ? "[overflow-wrap:anywhere]" : "truncate"} text-sm ${identityIsName ? NARROW_NAMED_LABEL : whole ? NARROW_WHOLE_LABEL : NARROW_LABEL}`}
        >
          {label}
        </span>
        {status}
        {reason && !expanded && (
          // The reason answers to the ROW (`@container/record-row`), not the
          // viewport: shown from a 45rem row at 22ch, widened to 40ch from a
          // 53rem row — where a typical row's fixed slots plus the label's
          // 12rem floor leave room for it at that cap. `shrink-[999]` makes
          // it the item that gives up width first, so the label (the row's
          // identifying text) keeps its 12rem basis even on a row whose
          // fixed slots are wider than typical. Below 45rem, and whenever it
          // truncates, the badge's title carries the full text.
          <span
            className="hidden @min-[45rem]/record-row:inline shrink-[999] text-xs text-muted-foreground truncate max-w-[22ch] @min-[53rem]/record-row:max-w-[40ch]"
            title={reason}
            data-testid={reasonTestId}
          >
            {reason}
          </span>
        )}
        {time}
        <Chevron
          className={`h-3.5 w-3.5 text-muted-foreground shrink-0 ${identityIsName ? NARROW_NAMED_CHEVRON : NARROW_CHEVRON}`}
        />
      </button>
      {expanded && children}
    </div>
  );
}
