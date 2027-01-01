/**
 * What the gates page may claim about a read, and the words it claims it in.
 *
 * `readClaims` turns one list read into facts: did the server apply the
 * filters, is the set complete, is there more. Everything else here says those
 * facts to the operator: the count, the notices, the empty answer and the row
 * an empty table shows. Nothing is claimed that the server did not echo: a
 * filter or a cursor an older coord or backend dropped is named, and its rows
 * are never presented as a filtered answer (`gatesList.ts` holds the rules).
 */

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { GlossaryTerm } from "@/components/console";
import type { GateOverviewRow } from "@/services/admin-dev-service";
import type { ListState } from "../_hooks/useGatesList";
import {
  clientNarrow,
  filtersKey,
  hasPagingKeys,
  isCoordDown,
  isDecisionView,
  matchingTotalOf,
  qApplied,
  shortId,
  unappliedFilters,
  type GatesView,
  type LinkedReading,
  type ListFilters,
  type VerdictChoice,
} from "../gatesList";
import { LiveRegion } from "./LiveRegion";

/** A read, and the controls it is shown under. */
export interface ReadClaimsInput {
  list: ListState;
  view: GatesView;
  verdict: VerdictChoice;
  searchText: string;
  debouncedQ: string;
  includeArchived: boolean;
  wouldReap: boolean;
  /** The filters the controls amount to now. */
  filters: ListFilters;
}

export interface ReadClaims {
  /** The cold-start outage: an empty envelope, which says nothing. */
  coordDown: boolean;
  /** The rows were read under filters other than the controls show. */
  listIsForOtherFilters: boolean;
  /** The filters sent that the server did not echo. */
  unapplied: string[];
  /** The server did not confirm the filters, or cannot page. */
  skew: boolean;
  /** False only under `skew`, when coord did not search these rows for the text
   *  now typed: the table then searches them. True is no proof of a server
   *  search: a chip view sends none and searches its loaded rows. */
  qOnServer: boolean;
  /** The rows the table may show: narrowed here under skew. */
  tableRows: GateOverviewRow[];
  /** How many match on the server: `null` when it could not count them,
   *  `undefined` when it made no claim. */
  matching: number | null | undefined;
  /** The first row of a decision view is the oldest waiting. */
  oldestFirstComplete: boolean;
  /** A decision view holds a part of its set only. */
  decisionIncomplete: boolean;
  moreOnServer: boolean;
  /** "Load more" continues these rows. */
  canLoadMore: boolean;
  /** No filter is set but the default ones. */
  isDefaultFilters: boolean;
}

export function readClaims({
  list,
  view,
  verdict,
  searchText,
  debouncedQ,
  includeArchived,
  wouldReap,
  filters,
}: ReadClaimsInput): ReadClaims {
  const decisionView = isDecisionView(view);
  const { overview } = list;
  const coordDown = isCoordDown(overview);
  // The rows on screen were read under filters other than the controls show
  // (a filter read is in flight): "Load more" would continue the old query.
  const listIsForOtherFilters =
    filtersKey(list.filters) !== filtersKey(filters);
  const unapplied = overview ? unappliedFilters(list.filters, overview) : [];
  const skew =
    !!overview &&
    !coordDown &&
    (unapplied.length > 0 || !hasPagingKeys(overview));
  // Whether coord confirmed it applied the search text. Skew can come from
  // another filter alone; coord's `q` answer then still stands, so neither the
  // table nor the scope notice treats it as unsearched (plan Phase 2 item 4:
  // no client narrowing on top of a server-applied `q`). Under skew that holds
  // only for rows read with the search now typed: while that search waits out
  // its debounce or its read is in flight, the rows on screen were not
  // searched by coord for it, so the table searches them itself and the
  // notice claims nothing. (Outside skew the table waits for coord's answer.)
  const qOnServer =
    !skew ||
    (searchText.trim() === debouncedQ &&
      list.filters.q === filters.q &&
      qApplied(list.filters, overview));
  // In the skew fallback the page narrows the rows it holds itself, and says so.
  const tableRows = skew ? clientNarrow(list.rows, list.filters) : list.rows;
  // `null`: coord served the page but could not count it (UNKNOWN).
  const matching = !skew && overview ? matchingTotalOf(overview) : undefined;
  // The decision view's oldest-first order is the oldest WAITING only when the
  // whole set is loaded: not in the skew fallback (the newest page only), and
  // not when the walk stopped or hit its cap.
  const oldestFirstComplete =
    decisionView &&
    !skew &&
    // A last page coord marks truncated with no cursor to continue left
    // matching rows unread.
    overview?.truncated !== true &&
    !list.pagingStopped &&
    !list.walkCapped &&
    list.walkInterrupted === null;
  const moreOnServer =
    !skew &&
    (list.nextCursor !== null ||
      (overview?.truncated === true && list.pagesLoaded === 1));
  const isDefaultFilters =
    view === "all" &&
    verdict === "open" &&
    !debouncedQ &&
    !includeArchived &&
    !wouldReap;
  return {
    coordDown,
    listIsForOtherFilters,
    unapplied,
    skew,
    qOnServer,
    tableRows,
    matching,
    oldestFirstComplete,
    decisionIncomplete:
      decisionView && !skew && !oldestFirstComplete && list.rows.length > 0,
    moreOnServer,
    canLoadMore: !skew && !!list.nextCursor && !list.pagingStopped,
    isDefaultFilters,
  };
}

/**
 * The "shown of matching" line of a paged answer. `shown` is what the table
 * renders after its own Kind / Continuation (and, in the chip views, search)
 * narrowing, so the line never claims rows are on screen that are not. A
 * `null` total is coord's failed count: UNKNOWN, said as such.
 */
function shownOfMatching(
  shown: number,
  loaded: number,
  matching: number | null
): string {
  if (matching === null)
    return shown === loaded
      ? `${loaded} shown; the server could not count how many match`
      : `${shown} shown of ${loaded} loaded; the server could not count how many match`;
  return shown === loaded
    ? `${loaded} shown of ${matching} matching`
    : `${shown} shown of ${loaded} loaded (${matching} matching)`;
}

/**
 * What to do about matches a read that does not page left unloaded. Coord's
 * `enumerate_via` names the pageable read (`verdict=<v>` for the All-verdicts
 * read); an absent hint is said as such rather than guessed.
 */
function unpageableHint(enumerateVia: string | null | undefined): string {
  if (!enumerateVia) return "this read does not page, so they are not loaded.";
  if (enumerateVia.startsWith("verdict="))
    return "this read does not page: pick a Verdict to page through them.";
  return `this read does not page: the server pages them by ${enumerateVia}.`;
}

/**
 * The count beside the table's title. The last two arms are functions of the
 * table's own row count: the table still narrows what it is given (and under
 * skew by the search text and the verdict too), so only it knows how many rows
 * survive.
 */
export function countNote(
  { coordDown, matching }: ReadClaims,
  list: ListState
): ReactNode | ((shown: number) => ReactNode) {
  return coordDown ? (
    <span data-testid="gates-shown-of-matching">
      Nothing loaded for these filters: coord is unavailable
    </span>
  ) : list.readFailed ? (
    <span data-testid="gates-shown-of-matching">
      Nothing loaded for these filters: the read failed
    </span>
  ) : matching !== undefined ? (
    (shown: number) => (
      <span data-testid="gates-shown-of-matching">
        {shownOfMatching(shown, list.rows.length, matching)}
      </span>
    )
  ) : (
    (shown: number) => (
      <span data-testid="gates-shown-of-matching">
        {shown} of {list.rows.length} gates loaded
      </span>
    )
  );
}

/** Why nothing is listed, and the gates the search's id names all the same. */
export interface EmptyAnswer {
  text: string;
  /** Gates with the searched id that these filters leave out. */
  outsideNote: string | null;
}

/** What the page answers when a read returned no row; `null` when it did, or
 *  when something else on the page says why nothing is shown. */
export function emptyAnswer(
  {
    coordDown,
    isDefaultFilters,
    listIsForOtherFilters,
    matching,
    moreOnServer,
    oldestFirstComplete,
    skew,
  }: ReadClaims,
  list: ListState,
  view: GatesView,
  verdictUnsupported: string | null,
  idHits: LinkedReading | null
): EmptyAnswer | null {
  if (!list.overview || coordDown || list.rows.length > 0 || verdictUnsupported)
    return null;
  const decisionView = isDecisionView(view);
  // A chip view read to its end, under the view now selected, is empty
  // because nothing waits on an operator: no filter of the operator's did
  // it (a chip view sends no search to the server, so a typed search
  // cannot empty it).
  const chipEmpty = oldestFirstComplete && !listIsForOtherFilters;
  const text = listIsForOtherFilters
    ? // The rows on hand answer other filters: claim nothing about these.
      "Loading gates for these filters…"
    : decisionView && !skew && !oldestFirstComplete
      ? // A chip view (no operator filters) whose walk did not finish.
        "No approvals loaded: the set did not finish loading"
      : chipEmpty
        ? view === "muted-approvals"
          ? "No muted approvals are waiting on an operator"
          : "No approvals are waiting on an operator"
        : skew
          ? "No gates returned"
          : isDefaultFilters &&
              // A failed count (`null`) with nothing more on the server is still
              // an empty answer: the page holds every row there is.
              (matching === 0 || (matching === null && !moreOnServer))
            ? "No open gates in this tenant"
            : "No gates match these filters";
  // The by-id lookup ignores the filters, so a hit sits outside them only
  // when the rows on hand are this view's whole answer: not while they
  // answer other filters, and not while a chip view's walk is unfinished.
  const answerKnown =
    !listIsForOtherFilters && !(decisionView && !skew && !oldestFirstComplete);
  const hitCount =
    answerKnown && idHits?.kind === "found" ? idHits.rows.length : 0;
  const outsideNote =
    hitCount === 1
      ? "1 gate with this id exists outside these filters."
      : `${hitCount} gates with this id exist outside these filters.`;
  return { text, outsideNote: hitCount > 0 ? outsideNote : null };
}

/** What the status region says: the answer, and the hint beside it. */
export function emptyAnswerText(a: EmptyAnswer): string {
  return a.outsideNote ? `${a.text}. ${a.outsideNote}` : a.text;
}

/** The empty answer, drawn. "gates" is the glossary's word in a "No … gates"
 *  sentence. */
export function GatesEmptyState({
  answer,
  onShowEverything,
}: {
  answer: EmptyAnswer;
  onShowEverything: () => void;
}) {
  const term = /^(No (?:open )?)gates( .*)$/.exec(answer.text);
  return (
    <div
      className="rounded-md border border-border px-3 py-8 text-center text-sm text-muted-foreground italic"
      data-testid="gates-empty"
      data-content-id="gates-empty-state"
    >
      {term ? (
        <>
          {term[1]}
          <GlossaryTerm id="gate">gates</GlossaryTerm>
          {term[2]}
        </>
      ) : (
        answer.text
      )}
      {answer.outsideNote && (
        <div className="mt-2 not-italic" data-testid="gates-id-outside-filters">
          {answer.outsideNote}{" "}
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={onShowEverything}
            data-testid="gates-clear-filters"
          >
            Clear filters
          </Button>
        </div>
      )}
    </div>
  );
}

/** The id lookup that could not be made, said; `null` when there is nothing to
 *  say. */
export function idLookupNote(
  idHits: LinkedReading | null,
  idText: string
): string | null {
  return idHits === null
    ? null
    : idHits.kind === "not-found"
      ? `No gate id starts with ${idText} in this tenant.`
      : idHits.kind === "unsupported"
        ? `This server cannot look up a gate by id yet, so ${idText} was searched as text only.`
        : idHits.kind === "coord-unavailable"
          ? `Coord is unavailable, so gate id ${idText} could not be looked up.`
          : idHits.kind === "timeout"
            ? `The lookup of gate id ${idText} timed out; Refresh to retry.`
            : idHits.kind === "failed"
              ? `The lookup of gate id ${idText} failed; Refresh to retry.`
              : null;
}

/**
 * Every notice about the read, in one live region that is mounted whether or
 * not one shows, so a screen reader announces a notice when it appears.
 */
export function GatesNotices({
  claims,
  list,
  view,
  debouncedQ,
  verdictUnsupported,
  restarted,
  moreUnavailable,
  pollPaused,
  idHits,
  onRefresh,
  onOpenGate,
}: {
  claims: ReadClaims;
  list: ListState;
  view: GatesView;
  debouncedQ: string;
  verdictUnsupported: string | null;
  restarted: boolean;
  moreUnavailable: string | null;
  /** Auto-refresh is on, and waits because more than one page is loaded. */
  pollPaused: boolean;
  idHits: LinkedReading | null;
  onRefresh: () => void;
  onOpenGate: (gateId: string) => void;
}) {
  const { coordDown, matching, qOnServer, skew, unapplied } = claims;
  const decisionView = isDecisionView(view);
  const idHitsNote = idLookupNote(idHits, debouncedQ);
  return (
    <LiveRegion
      testId="gates-notices"
      className="flex flex-col gap-3 empty:mb-0"
    >
      {skew && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-skew-notice"
        >
          {/* "Not confirmed", never "not applied": an older coord applies
              `verdict` without echoing it, so the page cannot tell the two
              apart and claims only what it observed. */}
          {unapplied.length > 0
            ? `The server did not confirm it applied: ${unapplied.join(", ")}. `
            : "The server did not say which filters it applied. "}
          These are the newest {list.rows.length} gates it returned and may
          include gates outside these filters; the filters below narrow this
          page only.
          {decisionView &&
            " The oldest gates may not be loaded, so the first row is the oldest loaded, not the oldest waiting."}
        </div>
      )}
      {verdictUnsupported && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-verdict-unsupported"
        >
          This server cannot filter by {verdictUnsupported} yet.
        </div>
      )}
      {list.pagingStopped && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-cursor-stopped"
        >
          The server did not return every matching gate; showing what is loaded.
          {decisionView &&
            " The oldest gates may not be loaded, so the first row is the oldest loaded, not the oldest waiting."}
        </div>
      )}
      {restarted && (
        <div
          className="rounded-md border border-border px-3 py-2 text-xs text-muted-foreground"
          data-testid="gates-cursor-restarted"
        >
          The list restarted from the newest gates: the server no longer accepts
          the old position.
        </div>
      )}
      {list.walkInterrupted !== null && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-walk-interrupted"
        >
          Coord became unavailable while this set was loading (
          {list.walkInterrupted}); showing the {list.rows.length} loaded. The
          oldest gates may not be loaded, so the first row is the oldest loaded,
          not the oldest waiting. Refresh to retry.
        </div>
      )}
      {moreUnavailable !== null && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-load-more-unavailable"
        >
          Coord is unavailable ({moreUnavailable}); the next page was not
          loaded. Load more again to retry.
        </div>
      )}
      {list.walkCapped && (
        <div
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
          data-testid="gates-walk-capped"
        >
          Showing the newest {list.rows.length} of {matching ?? "?"}; the oldest
          are not loaded.
        </div>
      )}
      {pollPaused && (
        <div
          className="flex items-center gap-2 text-xs text-muted-foreground"
          data-testid="gates-poll-paused"
        >
          Auto-refresh paused while {list.pagesLoaded} pages are loaded ·
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs"
            onClick={onRefresh}
            data-testid="gates-refresh-from-newest"
          >
            Refresh from the newest
          </Button>
        </div>
      )}
      {/* Also with an empty table: the "exist outside these filters" line
          below then has a link to open each hit as the Linked gate. */}
      {idHits?.kind === "found" && (
        <div
          className="flex flex-wrap gap-2 text-xs"
          data-testid="gates-id-hits"
        >
          {idHits.rows.map((g) => (
            <Button
              key={g.gate_id}
              variant="outline"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => onOpenGate(g.gate_id)}
              data-testid="gates-id-hit"
            >
              Gate {shortId(g.gate_id)}: {g.verdict}
            </Button>
          ))}
        </div>
      )}
      {/* The id lookup that could not be made is said, so a table with no
          row for the id never reads as "no such gate". */}
      {idHitsNote && (
        <div
          className="text-xs text-muted-foreground"
          data-testid="gates-id-lookup"
          data-kind={idHits?.kind}
        >
          {idHitsNote}
        </div>
      )}
      {/* The All view's search is coord's `q`: the id, the title's parts
          (plan, phase, claim kind, resource key), the work unit, an
          approval's question (`predicate.prompt`) and the continuation text.
          It does not match the `measures` line of any other predicate kind,
          which the table's own search used to: say so. */}
      {/* Not when coord did not confirm it applied `q`: the table then
          searches the loaded rows itself, measures included. */}
      {view === "all" && debouncedQ && !coordDown && qOnServer && (
        <div
          className="text-xs text-muted-foreground"
          data-testid="gates-search-scope"
        >
          This view searches gate id, plan, phase, resource key, claim kind,
          work unit, an approval&apos;s question and continuation text on the
          server, not the measures line of other gate kinds.
        </div>
      )}
    </LiveRegion>
  );
}

/**
 * The row of an empty table, when the table's own filters emptied it while the
 * server may hold more. It points at "Load more" only when that control is on
 * screen. Without it the read either does not page (verdict All: no cursor,
 * `enumerate_via` names the pageable read) or the server stopped continuing it.
 *
 * A chip view searches only the approvals it loaded. When its walk did not load
 * the whole set (capped, stopped, interrupted), an empty search is not an answer
 * about the server: say how much was searched, and that an id is looked up on
 * the server whatever its age.
 */
export function emptyRowMessage(
  { canLoadMore, decisionIncomplete, matching, moreOnServer, skew }: ReadClaims,
  list: ListState
): ReactNode {
  return skew && list.rows.length > 0 ? (
    <>
      None of the {list.rows.length} gates the server returned match these
      filters. It did not confirm it applied them, so matching gates may exist
      beyond these rows.
    </>
  ) : decisionIncomplete ? (
    <span data-testid="gates-empty-incomplete-walk">
      None of the {list.rows.length} loaded approvals match.{" "}
      {list.walkCapped
        ? `Only the newest ${list.rows.length} of ${matching ?? "an unknown number of"} approvals are loaded`
        : list.walkInterrupted !== null
          ? "Coord became unavailable before every approval was loaded"
          : "The server did not continue the read, so not every approval is loaded"}
      , so an older approval may match on the server. A gate id typed in the
      search is looked up on the server whatever its age.
    </span>
  ) : moreOnServer && list.rows.length > 0 ? (
    <>
      None of the {list.rows.length} loaded gates match the Kind or Continuation
      filters; more gates match on the server —{" "}
      {canLoadMore
        ? "load more to look further."
        : list.pagingStopped
          ? "the server did not continue the read, so they are not loaded."
          : unpageableHint(list.overview?.enumerate_via)}
    </>
  ) : undefined;
}
