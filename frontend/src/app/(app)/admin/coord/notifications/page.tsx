"use client";

/**
 * /admin/coord/notifications — the append-only `coord.notifications` feed.
 *
 * Plan `2026-08-05-coord-notifications-type-and-tab.md` Change 4. This is the
 * EVENT surface, the deliberate counterpart to coord's alerts (the CONDITION
 * type):
 *
 *   Alerts        — "what is wrong right now?"   fire → persist → resolve
 *   Notifications — "what happened while I was away?"  append-only, per-actor
 *                                                       read state
 *
 * Since plan
 * `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work` the
 * two have different AUDIENCES as well: alerts are agents' work (their
 * operator page is gone; the Dev Ops page's Conditions panel is the rollup),
 * and this feed is the operator's record of what agents DID — sensitive
 * agent actions and agent-authored policy changes. An
 * `agent_took_sensitive_action` row says whether and how it can be undone
 * (`NotificationRow`).
 *
 * ## Sorted and folded, because the feed outgrew a flat list
 *
 * Plan `2027-01-01-ux-operator-pages-batch-1` phase 5. Measured 2027-01-01:
 * 5,923 unread, about 125 new a day, most of them three routine events, with
 * the few worth reversing between them. So `groupNotifications` sorts the
 * loaded rows into Look first / Documents / Routine and folds repeats into one
 * line. The page opens on UNREAD rows (a `?ref=` link opens on all, since its
 * target may be read), reads coord's largest page (200), and can walk the
 * whole backlog in one click. Nothing is sorted that is not loaded, and the
 * strip says how much that is.
 *
 * Marking ALL read asks first: it cannot be undone and reaches rows that are
 * not loaded. Marking one fold or the routine section sends explicit ids.
 *
 * Conventions follow the sibling plan's SHARED UI CONVENTIONS section: one row
 * per event, one plain-language line (coord pre-renders `summary`), detail
 * behind the click, no UUID in the default view, existing `@/components/ui/*`
 * primitives, `httpClient`, and `POLL_INTERVAL_MS = 10_000` for this
 * foreground surface (the nav badge polls at 60s — it is a background hint).
 *
 * Two counts, and neither is `rows.length`: `total` and `unread_count` are
 * server-computed scalars. The endpoint is genuinely paged, so a count taken
 * from the returned array would report the PAGE SIZE — the exact misread this
 * plan exists to stop.
 *
 * Mark-read has two disjoint, explicit arms — `{notification_ids: [...]}` and
 * `{all: true}` — and the scope follows the VIEW. `{all: true}` marks every
 * unread row for this principal, and there is no mark-unread anywhere in the
 * API, so sending it from a filtered view would irreversibly mark hundreds of
 * events the operator cannot see. With any filter active the request carries
 * explicit ids instead, and the button says what it will do before the click.
 * `unread only` is not such a filter: it hides no unread row.
 * (Coord's earlier "absent body = mark all" spelling is gone: it made a
 * camelCase typo destroy a tenant's entire read state.)
 *
 * Degrade: coord answers `503 schema_migration_pending` on both routes until
 * the `coord.notifications` alembic revision deploys, and the coord PR lands
 * AFTER this one by design. That state renders as a quiet "not available yet"
 * note, never an error — and every call here opts out of `HttpClient`'s 5xx
 * retry for 503: the GET pollers via `NOTIFICATIONS_REQUEST_OPTIONS`, the
 * `mark-read` POST via the method rule plus `NOTIFICATIONS_MARK_READ_OPTIONS`. Retrying a deliberate,
 * days-long answer costs a measured 5 requests over ~15s, which this page's
 * 10s poller would overlap with itself while the first paint sat behind a
 * skeleton for the whole chain.
 *
 * ## Console style (Phase 3 Wave 5)
 *
 * This route landed AFTER the console plan was authored and was missing from
 * its census — see that plan's §4 correction. Migrated per
 * `frontend/docs/console-ui-style-guide.md`:
 *
 * - **R9** — the page-level `<Card><CardHeader><CardTitle>Notifications`
 *   wrapper is gone; `coord/layout.tsx` already renders the console `<h1>`.
 * - **R1** — a `<HealthStrip>` opens the page. Its counts are coord's own
 *   server-computed `total` / `unread_count` scalars, which this page ALREADY
 *   holds — not `rows.length`, which would report the page size, the exact
 *   misread the notifications plan exists to stop. The `N unread` / `N total`
 *   badges that were in the card title are those two counts.
 * - **R2/R5** — `<NotificationRow>` moved onto `<RecordRow>` /
 *   `<RecordDetail>` in the same commit. It was already row-shaped and already
 *   expanded in place; what changed is that it is the shared implementation
 *   rather than a second copy.
 * - **R6** — the list renders through `<RecordList>`, so an in-flight first
 *   read shows skeletons rather than an empty list asserting there is nothing;
 *   and the two count badges render `–` rather than `0` in every state where
 *   coord has not answered. That is what the second `loaded` flag below is
 *   for: `loading` settles on FAILURE too (it is cleared in a `finally`),
 *   which is right for the skeleton and wrong for a count.
 *
 *   **A THIRD flag, `readFailed`, was added by the post-merge audit of this
 *   wave.** `loaded` answers "did anything ever arrive" and `error` answers "is
 *   anything wrong on this page" — and neither answers the question a 10s
 *   poller makes urgent: *are the numbers on screen still current?* Without it
 *   a good first load followed by failing polls left a GREEN "137 unread
 *   events" sitting directly above this page's own "Failed to load…" line.
 *   R6's own note in the style guide now carries the general rule; the split
 *   it produces here is unknown (`–`, nothing ever read) versus stale (the
 *   real numbers, said to have stopped moving).
 *
 *   **A failed read has FOUR consumers on this page, and the commit that added
 *   `readFailed` wired one.** The others each made the same
 *   confident-false-claim in their own idiom:
 *
 *   - the `empty=` slot said "No notifications matching filters." after a read
 *     that never landed — the fabricated absence, made in words instead of a
 *     number, two elements under a strip that correctly said it could not read
 *     the feed. It now goes through the console's shared `readIsUnknown`, so
 *     the strip and the slot cannot drift apart;
 *   - the `?ref=` banner consulted `error`, which mark-read also writes, so a
 *     rejected POST made it blame the feed;
 *   - the mark-all tooltip promised "Marks ALL 137 unread… cannot be undone"
 *     off a count the strip was simultaneously labelling frozen — a stale
 *     number in front of an IRREVERSIBLE action.
 *
 *   **And the sweep that counted those four consumers re-spelled the
 *   predicate twice while fixing them** — the follow-up audit's finding, and
 *   the same shape one level in:
 *
 *   - the tooltip's staleness guard was `readFailed`, which is three of the
 *     FOUR ways coord's scalars stop being quotable. Under
 *     `migrationPending` — reachable after any good read, since the strip's
 *     own arm for it renders both badges `–` — it promised "Marks ALL 137
 *     unread… cannot be undone" about a number the page was simultaneously
 *     calling unknown. The strip is the surface that decides this, so it now
 *     publishes the answer as `health.readIsCurrent` and the tooltip asks
 *     rather than re-derives. The same state also left the button LIVE in
 *     front of a POST that can only 503, which this page swallows as the quiet
 *     degrade — a button that silently does nothing;
 *   - `pagingFailed` was split out of `readFailed` so a failed page would not
 *     stale the strip, and then folded straight back into one boolean at the
 *     `?ref=` banner. A failed "Load more" therefore reported "the feed above
 *     failed to load" about a feed the strip was painting green, and withheld
 *     the one remedy that applies — retrying the button. It is its own arm,
 *     ranked below the head failure, because when both are true the head is
 *     the bigger truth.
 *
 *   **And one flag was the wrong grain.** `loaded` is page-lifetime, so a
 *   success under one filter licensed an empty-state claim about a DIFFERENT
 *   filter whose read had failed — the same bug, one state over. The list is
 *   query-scoped and now reads `queryLoaded`; the strip keeps `loaded`,
 *   because its `unread_count` is a per-principal scalar that does not move
 *   with the filter.
 *
 * **The strip is never red or amber for a BACKLOG**, and that is the point:
 * this is an append-only EVENT feed, so an unread row blocks nobody and decays
 * into nothing. Amber would promise something else clears it; red would claim
 * "act now". Both are false. It IS amber whenever it cannot say what happened —
 * migration-pending, a first read that failed, before the first answer, a read
 * that answered without `unread_count`, and counts a since-failing poll left
 * standing. See `notificationsHealth.tsx`.
 *
 * **The kind filter and the unread-only switch deliberately stay a `<Select>`
 * and a `<Switch>`, not `<FilterTabs>`.** Both are SERVER-side (`?kind=`,
 * `?unread_only=`) and change what is fetched, so every tab but the active one
 * would carry `–` forever — the precedent `/plans` set in Wave 1. They are
 * also frozen authored testids (D4a). The counts an operator wants are in the
 * strip, taken from coord's scalars rather than from the loaded page.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { CheckCheck, Filter, RefreshCw } from "lucide-react";
import {
  HealthStrip,
  NAVIGATION_ONLY_PROPS,
  RecordList,
  createReadSequence,
  readIsUnknown,
} from "@/components/console";
import { NotificationGroupRow } from "@/components/admin/coord/NotificationGroupRow";
import { NotificationRow } from "@/components/admin/coord/NotificationRow";
import {
  AGENT_CLEARANCE_VIA,
  type NotificationSectionId,
  groupNotifications,
} from "@/components/admin/coord/notificationGroups";
import { deriveNotificationsHealth } from "@/components/admin/coord/notificationsHealth";
import {
  type CoordNotificationRow,
  type MarkReadResponse,
  type MarkReadSelection,
  type NotificationsResponse,
  MARK_ALL,
  NOTIFICATIONS_REQUEST_OPTIONS,
  NOTIFICATIONS_MARK_READ_OPTIONS,
  humanKind,
  isContractError,
  isMigrationPending,
  isUnread,
  kindOptions,
  linkedRefFindingHref,
  linkedRefNotice,
  matchesNotificationRef,
  mergeKindVocabulary,
  selectionIds,
} from "@/components/admin/coord/notificationStatus";
import {
  fetchNotifications,
  markNotificationsRead,
  type NotificationsQuery,
} from "@/lib/api/operations/notifications";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";

const POLL_INTERVAL_MS = 10_000;
/**
 * What a TIMER-driven head read passes: one request (no 5xx retry chain — the
 * next tick is the retry), with the 503 opt-out and the 429 arm kept as
 * `NOTIFICATIONS_REQUEST_OPTIONS` has them. Also what the mount and
 * filter-change head reads pass. Other reads an operator's click issues (mark
 * read, paging) keep the plain options.
 */
const NOTIFICATIONS_POLL_OPTIONS = {
  ...NOTIFICATIONS_REQUEST_OPTIONS,
  ...COORD_DASHBOARD_POLL_OPTIONS,
};
/**
 * Page size asked of coord: its maximum, since sorting needs rows to sort.
 * Coord owns the clamp; this is a request.
 */
const PAGE_SIZE = 200;
/** A timer's head read only has to reach back to the rows already held. */
const POLL_PAGE_SIZE = 50;
/** Ids per mark-read request; a fold can hold thousands. */
const MARK_CHUNK = 500;

/**
 * The filter entry for agent escalate clearances — coord stamps `detail.via` on
 * the notification its evidence door records, and `?via=` filters on it (plan
 * `2026-09-13-escalate-path-block-is-agent-clearable-on-evidence` 4.3). Not a
 * kind, so it cannot collide with one: kinds carry no colon.
 */
const CLEARANCES_FILTER = `via:${AGENT_CLEARANCE_VIA}`;

const SECTION_TEXT: Readonly<
  Record<NotificationSectionId, { title: string; hint?: string }>
> = {
  look: {
    title: "Look first",
    hint: "cannot be undone, skipped a check, or not a known routine event",
  },
  documents: { title: "Documents that direct the fleet" },
  routine: { title: "Routine" },
  read: { title: "Already read" },
};

/** `Dec 30, 10:12 PM`, or `null` for a time that is absent or unreadable. */
function shortTime(iso: string | null | undefined): string | null {
  const d = new Date(iso ?? "");
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
}

function buildQuery(params: {
  kind: string;
  unreadOnly: boolean;
  agentClearancesOnly?: boolean;
  cursor?: string | null;
  limit?: number;
}): NotificationsQuery {
  return {
    limit: params.limit ?? PAGE_SIZE,
    kind: params.kind !== "any" ? params.kind : undefined,
    unreadOnly: params.unreadOnly,
    via: params.agentClearancesOnly ? AGENT_CLEARANCE_VIA : undefined,
    cursor: params.cursor,
  };
}

export default function CoordNotificationsPage() {
  const [filter, setFilter] = useState("any");
  const agentClearancesOnly = filter === CLEARANCES_FILTER;
  const kind = agentClearancesOnly ? "any" : filter;
  const [unreadOnly, setUnreadOnly] = useState(true);

  const [rows, setRows] = useState<CoordNotificationRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [unreadCount, setUnreadCount] = useState<number | null>(null);

  const [loading, setLoading] = useState(true);
  /**
   * True once a read has SUCCEEDED — never merely "a read finished".
   *
   * `loading` is cleared in a `finally`, so it settles on failure too: exactly
   * what the SKELETON wants (stop spinning) and exactly what the COUNTS must
   * not use (a failed first read would fall through to `0 unread`, which is a
   * claim we have not earned). Two flags, two questions — the split `/history`
   * documents and Wave 2 propagated to /lands, /deploys, /agents and
   * /releases.
   */
  const [loaded, setLoaded] = useState(false);
  /**
   * True while the MOST RECENT head read failed. Not `error`, and not `!loaded`.
   *
   * `error` is the page's one error line and mark-read writes to it too, so it
   * answers "is anything wrong here", which is a different question from "are
   * the counts in the strip still current". `loaded` answers "did anything ever
   * arrive". Neither can express the state that matters most on a 10s poller:
   * a first load that WORKED followed by polls that stopped working, which
   * leaves real numbers on screen with nothing saying they froze.
   *
   * Crossed with `loaded`, this is the strip's two-arm unknown-vs-stale split —
   * see `notificationsHealth.tsx`. Cleared on every success, so a poll that
   * recovers un-stales the strip without a reload.
   */
  const [readFailed, setReadFailed] = useState(false);
  /**
   * Has the query CURRENTLY on screen answered? Reset by the filter effect.
   *
   * `loaded` above is page-lifetime — it is never set back to false — which is
   * right for the strip, whose `unread_count` is a per-principal scalar that
   * does not move with the filter. It is wrong for the LIST, which is entirely
   * query-scoped: a success under `kind=policy_change` says nothing about
   * whether `kind=gate_opened` has rows, so carrying that `loaded` across the
   * switch lets a failed read of the NEW filter render "No notifications
   * matching filters." — the same fabricated absence, one state over.
   *
   * This is what makes `readIsUnknown`'s "coord has CONFIRMED this window
   * empty" premise actually true at the slot that relies on it: the
   * confirmation has to be about the window being described, not about an
   * earlier one. Within a generation it behaves exactly like `loaded`, so the
   * anti-flicker property is unchanged — a blipped poll on a genuinely empty
   * filter still reads "nothing matches", not "unknown".
   */
  const [queryLoaded, setQueryLoaded] = useState(false);
  /**
   * The last PAGING read failed. Deliberately not folded into `readFailed`.
   *
   * `readFailed` is the state of the last HEAD read, and the strip is derived
   * from it: a failed "Load more" must not paint the head counts stale, since
   * the 10s poller is still refreshing them. But the `?ref=` banner asks a
   * different question — *did we manage to look everywhere* — and for that a
   * failed page IS a failed look. Without this it tells the operator the event
   * "may be older than these — load more", pointing at the button that just
   * failed.
   */
  const [pagingFailed, setPagingFailed] = useState(false);
  /**
   * The most recent SUCCESSFUL head read carried no `unread_count`, while an
   * earlier one did — so the scalars on screen are frozen even though nothing
   * failed.
   *
   * `applyEnvelope` below treats an absent scalar as UNKNOWN and leaves the
   * previous value standing, which is right; what was missing is anyone SAYING
   * so. `readFailed` is false (the read landed) and `loaded` is true, so the
   * strip took the green arm and reported a number from an earlier read as
   * current, and the mark-all tooltip promised it.
   *
   * Found from the other end: the nav badge polls this same route on its own
   * timer and had the identical hole, so it was fixed there first — leaving the
   * page, briefly, the LESS careful of two surfaces reading one scalar.
   */
  const [scalarStale, setScalarStale] = useState(false);
  const [loadingMore, setLoadingMore] = useState<"page" | "all" | null>(null);
  const [migrationPending, setMigrationPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [confirmMarkAll, setConfirmMarkAll] = useState(false);
  /**
   * What the open question is about, taken when it was asked. The list goes on
   * growing behind the dialog, and the answer must cover exactly what was asked.
   */
  const [markAsk, setMarkAsk] = useState<{
    /** `null`: everything unread, whatever is loaded. */
    ids: string[] | null;
    count: number | null;
    notLoaded: number | null;
    /** The routine section's button asked, not the one above the list. */
    routine?: boolean;
  }>({ ids: null, count: null, notLoaded: null });
  const [marking, setMarking] = useState<string | null>(null);
  const [vocabulary, setVocabulary] = useState<string[]>([]);

  /**
   * `?ref=<id>` — the deep link the landed-write feed on
   * `/admin/coord/prompt-document-proposals` uses to reach the event that
   * announced one write, and the reasoning its author recorded (plan
   * `2026-08-27-tenant-level-agent-authorable-stores.md`, Phase 4).
   *
   * Read once on mount from `window.location` rather than `useSearchParams`,
   * which would force this client page behind a Suspense boundary for a
   * one-shot read — the same call `/admin/coord/gates?gate=<id>` makes.
   *
   * It expands a row; it does NOT become a filter. `filterActive` below governs
   * the blast radius of mark-all-read, and quietly widening what counts as a
   * filter would change what that button does.
   */
  const [linkedRef, setLinkedRef] = useState<string | null>(null);
  const linkedApplied = useRef(false);
  /** False until the URL is read: it decides which rows the first read asks for. */
  const [urlRead, setUrlRead] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const ref = new URLSearchParams(window.location.search).get("ref");
    if (ref) {
      setLinkedRef(ref);
      // The linked event may have been read already.
      setUnreadOnly(false);
    }
    setUrlRead(true);
  }, []);

  /**
   * Generation counter for "the query currently on screen". The effect below
   * bumps it whenever the filters change; every request captures its value at
   * call time and drops its response if the value has moved on.
   *
   * Without it a reply still in flight when the operator switches filters
   * prepends the OLD filter's rows into the new list and — worse — calls
   * `setNextCursor` with a cursor minted under filter A while the page now
   * queries filter B, so the next "Load more" pages through the wrong query.
   * The 503 short-circuit narrows this window a lot (a retried 503 held a
   * request open for ~15s), but narrowing a race is not closing it.
   */
  const queryGenRef = useRef(0);

  /**
   * Generation counter for the LIST the "load older" walk extends. A head read
   * can replace the list without the query changing (Refresh, or a poll that
   * could not be joined on); a walk that went on after that would append page 6
   * to page 1 and no button could reach the pages between.
   */
  const walkGenRef = useRef(0);
  const retireWalk = useCallback(() => {
    walkGenRef.current += 1;
    setLoadingMore(null);
  }, []);

  /** The rows on screen, for a settling poll to compare with. */
  const rowsRef = useRef<CoordNotificationRow[]>([]);
  const nextCursorRef = useRef<string | null>(null);
  useEffect(() => {
    rowsRef.current = rows;
    nextCursorRef.current = nextCursor;
  }, [rows, nextCursor]);

  /** Head reads in the order they were sent; one overtaken is not applied. */
  const headSentRef = useRef(0);
  const headAppliedRef = useRef(0);
  /**
   * Mark requests still open, and the newest head read sent by the time the
   * last one ended. A read that overlapped a mark may count rows as read that
   * this page does not know about yet.
   */
  const marksOpenRef = useRef(0);
  const headSentAtMarkEndRef = useRef(0);

  /**
   * Events marked read here, by id. A poll sent before the mark landed answers
   * with them still unread; without this it would bring them back, and no later
   * unread-only poll would correct it.
   */
  const markedRef = useRef(new Map<string, string>());
  const applyMarks = useCallback(
    (page: CoordNotificationRow[]) =>
      page.map((n) => {
        const at = markedRef.current.get(n.notification_id);
        return at && isUnread(n) ? { ...n, read_at: at } : n;
      }),
    []
  );

  /**
   * Whether `unread_count` on screen came from the most recent read that could
   * have carried it — as a SEQUENCE, through the console's shared module rather
   * than a boolean this page spells for itself.
   *
   * Three writers touch that scalar and none of them ordered: the head read,
   * `loadMore`, and `markRead`'s POST response. A flag was enough while only
   * one of them wrote it; it stopped being enough the moment the POST started
   * clearing it, because a POST that hangs past a head read can then land and
   * report "current" about a number the newer read declined to confirm.
   * `createReadSequence` is the same arithmetic `CoordNav`'s badges run — R6's
   * own "import the predicate, do not re-spell it", applied to the module this
   * page's audit produced.
   *
   * A ref, because a settling read has to see its own writes in the same tick.
   *
   * This page reads `isStale()` and never `hasDelivered()` — `unreadCount ===
   * null` is the same question here, and provably so: `setUnreadCount` runs iff
   * `settle(…) && carried`, which is exactly when the module advances
   * `delivered`. Stated rather than left to be rediscovered, because two
   * spellings of one fact is what this module exists to stop.
   */
  const scalarSeqRef = useRef<ReturnType<typeof createReadSequence> | null>(
    null
  );
  if (scalarSeqRef.current === null) {
    scalarSeqRef.current = createReadSequence();
  }

  /**
   * `fromHead` is not cosmetic. `applyEnvelope` now writes a staleness VERDICT
   * as well as values, and only the head read is entitled to one.
   *
   * `pagingFailed` exists in this file precisely because "a failed Load more
   * must not paint the head counts stale, since the 10s poller is still
   * refreshing them" — and writing `scalarStale` from a paging response
   * reintroduced that coupling through the other door: a cursor page answering
   * without the scalar flipped a green strip to "These counts stopped
   * updating" and dropped the figure from the mark-all tooltip, as a direct
   * result of the operator's own click, self-healing only on the next tick.
   * Values are still applied from either path — they are server scalars for
   * the same query — but the verdict follows the read the strip is derived
   * from.
   */
  const applyEnvelope = useCallback(
    (body: NotificationsResponse, seq: number, fromHead: boolean) => {
      const sequence = scalarSeqRef.current!;
      // Scalars, never `notifications.length`. Absence is UNKNOWN, so the
      // previous value stands rather than silently reading zero — and, since
      // standing silently is what made the strip quote a frozen number as
      // current, absence now also says so.
      if (typeof body.total === "number") setTotal(body.total);
      const carried = typeof body.unread_count === "number";
      // `counts: fromHead` is the whole of the paging fix. A cursor page can
      // still DELIVER the scalar, but its silence says nothing — `pagingFailed`
      // exists in this file precisely because "a failed Load more must not
      // paint the head counts stale, since the 10s poller is still refreshing
      // them", and letting a page's silence stale them brought that coupling
      // back through the other door.
      if (sequence.settle(seq, carried, fromHead) && carried) {
        setUnreadCount(body.unread_count!);
      }
      // The first read to answer WITHOUT the scalar is not a read that stopped
      // carrying it: `isStale()` stays false until something has been
      // delivered, so that state keeps its own arm and its own sentence ("The
      // unread count did not come back") instead of being told it is a number
      // that has gone out of date.
      setScalarStale(sequence.isStale());
    },
    []
  );

  /** Fetch the head page. `merge` keeps already-loaded later pages. */
  const fetchHead = useCallback(
    async (merge: boolean, polled = false) => {
      const gen = queryGenRef.current;
      const sent = (headSentRef.current += 1);
      // Taken BEFORE the request goes out, so the ticket orders reads by when
      // they were issued rather than by when they happened to come back.
      const scalarSeq = scalarSeqRef.current!.issue();
      try {
        const body = await fetchNotifications(
          buildQuery({
            kind,
            unreadOnly,
            agentClearancesOnly,
            limit: merge ? POLL_PAGE_SIZE : PAGE_SIZE,
          }),
          polled ? NOTIFICATIONS_POLL_OPTIONS : NOTIFICATIONS_REQUEST_OPTIONS
        );
        if (queryGenRef.current !== gen) return;
        // A poll that a Refresh has overtaken would take newer rows away.
        if (sent < headAppliedRef.current) return;
        headAppliedRef.current = sent;
        const page = applyMarks(body.notifications ?? []);
        // A poll is joined on at its LAST row: everything the list holds from
        // there up is what the poll just answered for, so a row it left out was
        // read somewhere else and goes. When the list does not hold that row,
        // events arrived that neither has (a laptop that slept), and joining
        // would hide them: the list starts again. Two answers need no join: one
        // with nothing behind it is the whole list, and one that reaches past
        // the oldest row held only extends it, so paging goes on as it was.
        const last = page[page.length - 1]?.notification_id;
        const indexOfLast = (held: readonly CoordNotificationRow[]) =>
          held.findIndex((n) => n.notification_id === last);
        const listed = (n: CoordNotificationRow) => !unreadOnly || isUnread(n);
        const held = rowsRef.current;
        const oldest = held.filter(listed).pop()?.notification_id;
        const extendsList =
          nextCursorRef.current !== null &&
          page.some((n) => n.notification_id === oldest);
        const at = indexOfLast(held);
        // More unread rows held than coord counts: some below the poll's reach
        // were read somewhere else, and only reading again says which.
        const overlappedMark =
          marksOpenRef.current > 0 || sent <= headSentAtMarkEndRef.current;
        const holdsReadRows =
          !overlappedMark &&
          unreadOnly &&
          kind === "any" &&
          !agentClearancesOnly &&
          typeof body.unread_count === "number" &&
          [...page, ...held.slice(at + 1)].filter(isUnread).length >
            body.unread_count;
        const startOver =
          !merge ||
          body.next_cursor == null ||
          (at === -1 && !extendsList) ||
          (at !== -1 && holdsReadRows);
        // A walk still running belongs to the list being replaced.
        if (startOver) retireWalk();
        setRows((prev) =>
          startOver || indexOfLast(prev) === -1
            ? page
            : [...page, ...prev.slice(indexOfLast(prev) + 1)]
        );
        setVocabulary((prev) => mergeKindVocabulary(prev, page));
        if (startOver) {
          // A head read that does not merge THROWS THE WALK AWAY and starts a
          // new one, so the old walk's failure goes with it. The filter effect
          // already resets this before calling us; Refresh calls the same
          // function and did not, so a failed "Load more" survived a Refresh
          // that had discarded the very pages it was talking about — and if the
          // new head answered with no cursor, the banner pointed at a "Load
          // more" button that is no longer rendered. Reset beside the cursor it
          // belongs to, so the two callers of this path cannot disagree again.
          setNextCursor(body.next_cursor ?? null);
          setPagingFailed(false);
        }
        applyEnvelope(body, scalarSeq, true);
        setMigrationPending(false);
        setLoaded(true);
        // This query has now answered — the list may speak for it.
        setQueryLoaded(true);
        setError(null);
        setReadFailed(false);
      } catch (e) {
        // The guard covers the failure arms too: a stale 503 must not flip the
        // new query's view to "not available yet", and a stale 500 must not
        // stamp an error over a query that is fine.
        if (queryGenRef.current !== gen) return;
        // Nor may a read that a newer one has already answered over.
        if (sent < headAppliedRef.current) return;
        if (isMigrationPending(e)) {
          // Expected until the coord migration deploys — not an error, and not
          // a stale-counts state either: `migrationPending` is checked first by
          // the strip and speaks for itself.
          setMigrationPending(true);
          setError(null);
          setReadFailed(false);
        } else {
          setError(
            `Failed to load: ${e instanceof Error ? e.message : String(e)}`
          );
          setReadFailed(true);
        }
      } finally {
        if (queryGenRef.current === gen) setLoading(false);
      }
    },
    [
      kind,
      unreadOnly,
      agentClearancesOnly,
      applyEnvelope,
      applyMarks,
      retireWalk,
    ]
  );

  // Keyset paging: `next_cursor` is opaque and only meaningful for the query
  // that produced it, which is why a filter change resets the walk below.
  // `all` walks to the end, one page at a time, so the whole backlog is sorted.
  const loadOlder = useCallback(
    async (all: boolean) => {
      let cursor = nextCursor;
      if (!cursor) return;
      const gen = queryGenRef.current;
      const walk = walkGenRef.current;
      const retired = () =>
        queryGenRef.current !== gen || walkGenRef.current !== walk;
      setLoadingMore(all ? "all" : "page");
      try {
        do {
          const scalarSeq = scalarSeqRef.current!.issue();
          const body: NotificationsResponse = await fetchNotifications(
            buildQuery({ kind, unreadOnly, agentClearancesOnly, cursor }),
            NOTIFICATIONS_REQUEST_OPTIONS
          );
          if (retired()) return;
          const page = applyMarks(body.notifications ?? []);
          setRows((prev) => {
            const seen = new Set(prev.map((n) => n.notification_id));
            return [
              ...prev,
              ...page.filter((n) => !seen.has(n.notification_id)),
            ];
          });
          setVocabulary((prev) => mergeKindVocabulary(prev, page));
          // An empty page ends the walk even if coord still hands back a
          // cursor — otherwise a fully-deduped page leaves an enabled button
          // that does nothing when clicked.
          cursor = page.length === 0 ? null : (body.next_cursor ?? null);
          setNextCursor(cursor);
          applyEnvelope(body, scalarSeq, false);
          setError(null);
          setPagingFailed(false);
        } while (all && cursor);
      } catch (e) {
        if (retired()) return;
        if (isMigrationPending(e)) setMigrationPending(true);
        else {
          setError(
            `Failed to load: ${e instanceof Error ? e.message : String(e)}`
          );
          // NOT `setReadFailed` — the head counts are still being refreshed by
          // the poller, so staling the strip for a failed page would be a claim
          // of its own. What this does invalidate is "we looked at everything
          // that is loadable".
          setPagingFailed(true);
        }
      } finally {
        if (!retired()) setLoadingMore(null);
      }
    },
    [
      kind,
      unreadOnly,
      agentClearancesOnly,
      nextCursor,
      applyEnvelope,
      applyMarks,
    ]
  );

  // Filter change resets the page walk — a cursor is only meaningful within
  // the query that produced it — and retires every response still in flight
  // for the previous filter.
  //
  // Timer ticks are single-flight and no-retry (plan
  // `2026-09-25-fleet-worktree-slots-hang-mechanism-and-safe-reland` D5): a
  // tick that finds ANY head read outstanding is skipped, and the next tick —
  // not `httpClient`'s 5xx backoff chain — is the retry.
  //
  // This page deliberately does NOT use `useSingleFlight`, whose refresh
  // queues behind an outstanding read. A filter change is a new QUESTION and
  // must answer at once, beside a read still open for the old one (the
  // generation guard in `fetchHead` discards the old answer); that is the list
  // pages' capability, the one `useGuardedPoll` documents. So the read a
  // filter change starts is issued directly and only the ticks are latched,
  // by counting the reads outstanding.
  const headReadsOutstanding = useRef(0);
  const readHead = useCallback(
    async (merge: boolean) => {
      headReadsOutstanding.current += 1;
      try {
        // The mount and filter-change read is no-retry too: a slow coord would
        // otherwise cost a retry chain per edit; the next tick is the retry.
        await fetchHead(merge, true);
      } finally {
        headReadsOutstanding.current -= 1;
      }
    },
    [fetchHead]
  );

  useEffect(() => {
    if (!urlRead) return;
    queryGenRef.current += 1;
    setLoading(true);
    setRows([]);
    // The new query has answered nothing yet, and no page of it has failed.
    // `loaded` is deliberately NOT reset — see its declaration.
    setQueryLoaded(false);
    setPagingFailed(false);
    setNextCursor(null);
    retireWalk();
    setOpenRow(null);
    setOpenGroup(null);
    void readHead(false);
    const id = setInterval(() => {
      if (headReadsOutstanding.current > 0) return;
      void readHead(true);
    }, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [readHead, urlRead, retireWalk]);

  const markRead = useCallback(
    async (selection: MarkReadSelection, bulk = false) => {
      const gen = queryGenRef.current;
      const scalarSeq = scalarSeqRef.current!.issue();
      const ids = selectionIds(selection);
      setMarking(bulk || ids === null ? "all" : (ids[0] ?? "all"));
      marksOpenRef.current += 1;
      try {
        // The selection object IS the wire body — `{notification_ids: [...]}`
        // or `{all: true}`, snake_case, never both keys. Coord rejects
        // anything else with a 400 rather than falling back to mark-all.
        const requests: MarkReadSelection[] =
          ids === null || ids.length <= MARK_CHUNK
            ? [selection]
            : Array.from(
                { length: Math.ceil(ids.length / MARK_CHUNK) },
                (_, i) => ({
                  notification_ids: ids.slice(
                    i * MARK_CHUNK,
                    (i + 1) * MARK_CHUNK
                  ),
                })
              );
        const now = new Date().toISOString();
        // Taken before the request: an event that arrives while mark-all is
        // open was not marked by it.
        const heldIds = rowsRef.current.map((n) => n.notification_id);
        let body: MarkReadResponse = {};
        for (const request of requests) {
          body = await markNotificationsRead(
            request,
            NOTIFICATIONS_MARK_READ_OPTIONS
          );
          // Recorded per request: a later one failing does not undo this one.
          for (const id of selectionIds(request) ?? heldIds) {
            markedRef.current.set(id, now);
          }
          // By event id, so it holds for whatever query is on screen by now.
          setRows(applyMarks);
        }
        if (queryGenRef.current !== gen) return;
        // The mark-read door is a DELIVERY of this scalar — coord computed it
        // for this principal just now — and the bookkeeping has to say so. It
        // was left out when `applyEnvelope` became the sole author of the
        // verdict, and a later "have we ever seen one?" gate then made the
        // omission PERMANENT in one direction: against a feed that never
        // carries the scalar, a mark-all wrote a real `0` into state while the
        // gate stayed shut, so nothing could ever stale it again and the strip
        // settled into a green "you have seen everything coord recorded" over a
        // number the FEED has never delivered.
        //
        // `counts: false` is what keeps it a delivery WITHOUT making it a read:
        // this is a write's response, so it can carry the scalar as a courtesy,
        // but its silence says nothing about the feed and must never stale the
        // strip. And going through the sequence at all is what stops the
        // reverse — a POST that hangs past a newer head read landing afterwards
        // and reporting "current" about a number that read declined to confirm.
        const scalarCarried = typeof body?.unread_count === "number";
        const sequence = scalarSeqRef.current!;
        if (sequence.settle(scalarSeq, scalarCarried, false) && scalarCarried) {
          setUnreadCount(body.unread_count!);
        }
        setScalarStale(sequence.isStale());
        setError(null);
        const nothingUnreadHeld = rowsRef.current.every(
          (n) => !isUnread(n) || markedRef.current.has(n.notification_id)
        );
        if (ids === null) {
          // Every read still open was asked before the mark and would bring
          // rows back as unread. Nothing unread is left behind the cursor; the
          // next poll brings what has arrived since.
          queryGenRef.current += 1;
          setLoading(false);
          retireWalk();
          if (unreadOnly) setNextCursor(null);
        } else if (unreadOnly && nothingUnreadHeld && nextCursor) {
          // Everything loaded is read and more unread rows lie behind it.
          void fetchHead(false);
        }
      } catch (e) {
        if (queryGenRef.current !== gen) return;
        const message = e instanceof Error ? e.message : String(e);
        if (isContractError(e)) {
          // A rejected BODY, not an unavailable server. Loud on purpose: the
          // alternative is a button that silently does nothing forever.
          setError(
            `Could not mark read — the request was rejected (${message}). ` +
              "That is a client/contract bug, not a coord outage."
          );
        } else if (isMigrationPending(e)) {
          setMigrationPending(true);
        } else {
          setError(`Could not mark read: ${message}`);
        }
      } finally {
        marksOpenRef.current -= 1;
        headSentAtMarkEndRef.current = headSentRef.current;
        setMarking(null);
      }
    },
    [unreadOnly, nextCursor, fetchHead, applyMarks, retireWalk]
  );

  const kinds = useMemo(
    () => kindOptions(vocabulary, kind),
    [vocabulary, kind]
  );

  /**
   * The rows as listed: sorted into sections, repeats folded. Display only —
   * `rows` stays in fetch order, which is what paging and the merge in
   * `fetchHead` are written against.
   */
  const sections = useMemo(
    () => groupNotifications(unreadOnly ? rows.filter(isUnread) : rows),
    [rows, unreadOnly]
  );

  /**
   * The linked row, if it is on the page that is loaded.
   *
   * `null` while a `linkedRef` is set is a real, reportable state — the event
   * may be older than the loaded page, or excluded by the current filter — and
   * the banner says which rather than leaving the operator on an ordinary feed
   * wondering whether the link worked.
   */
  const linkedMatch = useMemo(() => {
    if (!linkedRef) return null;
    return (
      rows.find((n) => matchesNotificationRef(n, linkedRef))?.notification_id ??
      null
    );
  }, [rows, linkedRef]);

  // One-shot: expand the linked row when it first arrives. Guarded so a later
  // poll cannot re-open a row the operator has since collapsed.
  useEffect(() => {
    if (!linkedMatch || linkedApplied.current) return;
    const group = sections
      .flatMap((s) => s.groups)
      .find((g) => g.rows.some((n) => n.notification_id === linkedMatch));
    if (!group) return;
    linkedApplied.current = true;
    setOpenGroup(group.key);
    setOpenRow(linkedMatch);
    // After the fold has opened: the row may be far below the first screen.
    requestAnimationFrame(() =>
      document
        .querySelector(`[data-row-key="${linkedMatch}"]`)
        ?.scrollIntoView?.({ block: "center" })
    );
  }, [linkedMatch, sections]);

  /**
   * The fold to show open. The one the opened event is in comes first: an event
   * read on its own line stays open when a second one folds with it.
   */
  const shownGroup = useMemo(
    () =>
      sections
        .flatMap((s) => s.groups)
        .find((g) => g.rows.some((n) => n.notification_id === openRow))?.key ??
      openGroup,
    [sections, openRow, openGroup]
  );

  const unreadRows = useMemo(() => rows.filter(isUnread), [rows]);

  const narrowed = filter !== "any";
  const health = deriveNotificationsHealth({
    unreadCount,
    total: unreadOnly ? undefined : total,
    loaded,
    migrationPending,
    // `readFailed`, not `error !== null && !loaded`. The old expression could
    // only ever describe a FIRST read that failed, so the far more common
    // state — a good first load followed by polls that stopped succeeding —
    // fell through to the green arm and reported frozen counts as current.
    // It also folded in mark-read failures, which say nothing about whether
    // the counts are fresh.
    failed: readFailed,
    // ...and the third way they stop being current, which neither of the two
    // above can express: a read that LANDED carrying no scalar.
    scalarStale,
    // Under a filter the loaded rows are not the newest of everything unread,
    // so the strip stays with the plain count.
    sorted: narrowed
      ? undefined
      : {
          look: sections.find((s) => s.id === "look")?.count ?? 0,
          loaded: unreadRows.length,
          since: shortTime(unreadRows[unreadRows.length - 1]?.occurred_at),
        },
  });

  /**
   * Mark-read-in-bulk, and what it will actually do.
   *
   * `{notification_ids: null}` means "every unread row for this principal",
   * fleet-wide across every kind. Sending that from a FILTERED view is a trap:
   * an operator looking at 4 rows of one kind clicks a button labelled "Mark
   * all read" and silently marks the several hundred unread events they cannot
   * see — and there is no mark-UNREAD anywhere in the API, so it cannot be
   * undone. So the scope follows the view: with any filter active the request
   * carries the explicit ids of the loaded unread rows, and the label says so
   * BEFORE the click rather than the toast saying so after.
   */
  const filterActive = narrowed;
  /**
   * Through the module's `isUnread`, not a fourth `!n.read_at`.
   *
   * The same R6 rule the rest of this page was just fixed for, applied to the
   * predicate that decides which rows the FILTERED arm irreversibly marks.
   * `notificationStatus.ts` exports the one spelling of "unread" and
   * `NotificationRow` imports it to decide how a row renders; this page had
   * three hand-rolled copies deciding what a click destroys, so the row and
   * the button could have disagreed about the same row. That the current
   * spellings happen to match is not the property worth having — "unread ⇔
   * no `read_at` for this principal" is coord's contract, and it belongs in
   * one place for the same reason `readIsUnknown` does.
   */
  const loadedUnreadIds = useMemo(
    () => unreadRows.map((n) => n.notification_id),
    [unreadRows]
  );
  /**
   * The number the tooltip is allowed to promise — the FOURTH consumer of that
   * failed poll, and the one where being confidently wrong costs the most.
   *
   * Unfiltered, this is coord's `unread_count`, which is only ever as good as
   * the read that delivered it. The strip is the surface that decides that, so
   * the guard is `health.readIsCurrent` rather than a second spelling here:
   * the first cut wrote `readFailed`, which covers the stale arm and misses
   * `migrationPending` — where the strip renders both badges as `–` and the
   * tooltip, one element away, still promised "Marks ALL 137 unread
   * notifications… This cannot be undone". A stale number is bad in front of an
   * IRREVERSIBLE action; a number the page is simultaneously calling unknown is
   * worse. So whenever the counts are not current the tooltip drops the figure
   * and keeps the warning — the unfiltered arm marks every unread row for this
   * principal regardless of what the number says, which is exactly why the
   * number must not be the reassuring part.
   *
   * The filtered arm is unaffected: it counts LOADED rows, which are not a
   * coord scalar and cannot go stale behind our back.
   */
  const markAllCount = filterActive
    ? loadedUnreadIds.length
    : health.readIsCurrent
      ? unreadCount
      : null;
  /**
   * Under `migrationPending` there is no table to mark, so the POST is a
   * guaranteed 503 that this page swallows as the quiet degrade — a button that
   * silently does nothing, which is the outcome `isContractError` exists to
   * avoid one arm over. Disabled outright rather than left live off a count
   * from before the table went away. The Refresh button deliberately stays
   * enabled: it is the recovery path, not a write.
   *
   * `migrationPending` and NOT `health.readIsCurrent`, one line under a fix for
   * re-spelling — because they answer different questions and only one of them
   * is this button's. `readIsCurrent` is false on a failed poll too, and a
   * stale count is no reason to refuse the write: the unfiltered arm marks
   * every unread row regardless of any number, so it still does the right thing
   * against a feed that has stopped answering. What stops it here is that the
   * STORE cannot be written, which is a fact about coord's deployment rather
   * than about the freshness of a read.
   */
  /**
   * The unfiltered arm, and the one `?? 0` this page had left standing.
   *
   * `!((unreadCount ?? 0) > 0 || rows.some(unread))` reads a MISSING count as
   * zero, which is the fabrication `notificationsHealth.tsx` exists to stop —
   * made here in an affordance instead of in words. After a first read that
   * failed, `unreadCount` is `null` and `rows` is `[]`, so the strip says
   * "Could not read the feed", the list says "whether anything is waiting for
   * you is unknown, not none", and between them the button greyed itself out:
   * a third surface answering the same question, and the only one answering it
   * confidently, wrongly, and without a sentence anyone could argue with.
   *
   * The disable now needs a REASON the page actually holds, which is exactly
   * the standard the `migrationPending` line above was argued to: *the STORE
   * cannot be written*. Not knowing the count is not such a reason — the
   * unfiltered arm sends `{all: true}` and coord marks every unread row for
   * this principal regardless of any number we hold, so an unknown count
   * costs the request nothing. If there is genuinely nothing unread the POST
   * is a no-op that answers `marked: 0`; if the feed is merely unreadable it
   * does the work the operator asked for. Neither outcome is the silent
   * nothing a disabled button promises.
   *
   * So: disabled only on an AFFIRMATIVE zero — coord's scalar actually said
   * `0`, THE READ THAT DELIVERED IT IS CURRENT, and no loaded row contradicts
   * it. Every other state keeps the button live, which is the same direction
   * §2's reasoning already took ("a stale count is no reason to refuse the
   * write").
   *
   * `health.readIsCurrent` is that middle term and it is not optional. Without
   * it this predicate reads a RETAINED zero as knowledge: `applyEnvelope` keeps
   * the previous scalar when a poll fails, so a feed that answered `0` and then
   * went dark leaves a frozen `0` in state while new events arrive — and the
   * button greys out under a strip headlined "These counts stopped updating"
   * whose detail line says, in words, "what has arrived since the last good
   * read is UNKNOWN". That is the same defect one state over, and re-deriving
   * "may I quote this scalar?" from the raw value is exactly what R6's fourth
   * rule forbids: the strip owns that verdict and publishes it, two
   * declarations above, where `markAllCount` already consults it.
   */
  const knownNothingUnread =
    health.readIsCurrent && unreadCount === 0 && !rows.some(isUnread);
  const markAllDisabled =
    migrationPending ||
    (filterActive
      ? loadedUnreadIds.length === 0 || loadingMore !== null
      : knownNothingUnread);
  /** How many unread rows mark-all would reach that are not on this page. */
  const notLoadedCount =
    markAllCount === null
      ? null
      : Math.max(0, markAllCount - unreadRows.length);
  const markAllLabel = filterActive
    ? `Mark ${loadedUnreadIds.length} shown read`
    : "Mark all read";
  const markAllTitle = filterActive
    ? `Marks only the ${loadedUnreadIds.length} unread row(s) loaded under the current filter.`
    : markAllCount != null
      ? `Marks ALL ${markAllCount} unread notifications, including kinds not shown here. This cannot be undone.`
      : "Marks ALL unread notifications, including kinds not shown here. This cannot be undone.";

  /**
   * The read failed and coord has never answered — so the LIST is unknown too,
   * not empty.
   *
   * The same two booleans the strip is derived from, through the same shared
   * predicate, because they have to agree: the wave shipped a page that would
   * say "Could not read the feed" in the strip and, two elements below,
   * "No notifications matching filters." in the list — the very
   * confident-false-claim the strip was just fixed to stop making, left
   * standing in the slot that makes it in WORDS.
   *
   * It is the ordinary failed-first-load state, not a corner: `loading` is
   * cleared in a `finally` so it settles on failure, and `rows` is `[]`, so
   * `RecordList`'s `loaded` prop below is `true` and the `empty` node renders.
   *
   * Keyed on `queryLoaded` rather than on `rows.length`, per `readIsUnknown`'s
   * own reasoning: a filter whose window is genuinely empty must not flip to
   * "unknown" and back on every blipped poll. `queryLoaded` rather than
   * `loaded` because the premise that reasoning rests on — "coord has
   * CONFIRMED this window empty" — is only true of the window currently being
   * described; see its declaration.
   */
  const feedUnknown = readIsUnknown(queryLoaded, readFailed);

  // One state object for the `?ref=` banner, read by BOTH the sentence and
  // the findings link beside it, so they are derived from the same inputs.
  const linkedRefState: Parameters<typeof linkedRefNotice>[0] = {
    found: Boolean(linkedMatch),
    // The same predicate `RecordList`'s `loaded` uses below — nothing
    // has been read yet, so "not on this page" would be a claim
    // rather than a fact.
    loading: loading && rows.length === 0,
    // Not `error`. This arm says "the feed above failed to load", and
    // `error` is the page's ONE error line — mark-read writes to it
    // too, so a rejected POST made the banner blame a feed that had
    // loaded perfectly well.
    error: readFailed,
    // The paging arm needs this to keep the filter clause it would
    // otherwise drop — see `linkedRefNotice`. Wider than mark-all's
    // `filterActive`: `unread only` hides no unread row, but it does hide a
    // read event this link may point at.
    filterActive: filterActive || unreadOnly,
    // …and NOT folded into the line above, for the same reason the
    // strip keeps them apart. `readFailed || pagingFailed` made a
    // failed "Load more" report "the feed above failed to load" about a
    // feed the strip was simultaneously painting green — the two states
    // want different sentences and different remedies.
    pagingFailed,
    migrationPending,
  };
  const linkedFindingHref = linkedRef
    ? linkedRefFindingHref(linkedRefState, linkedRef)
    : null;

  return (
    <div
      className="p-3 sm:p-6 space-y-4"
      data-testid="coord-notifications-page"
    >
      <HealthStrip
        level={health.level}
        headline={health.headline}
        detail={health.detail}
        badges={health.badges}
        data-testid="coord-notifications-health"
      />

      <div className="flex items-center gap-2">
        <Filter className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" />
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger
            className="min-w-0 flex-1 sm:w-[230px] sm:flex-none"
            aria-label="Show"
            data-testid="coord-notifications-kind-select"
          >
            <SelectValue placeholder="kind" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Everything</SelectItem>
            <SelectItem
              value={CLEARANCES_FILTER}
              data-testid="coord-notifications-agent-clearances-only"
            >
              Review holds agents released
            </SelectItem>
            {kinds.map((k) => (
              <SelectItem key={k} value={k}>
                {humanKind(k)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex shrink-0 items-center gap-1.5 sm:ml-2 sm:mr-auto">
          <Switch
            id="unread-only"
            checked={unreadOnly}
            onCheckedChange={setUnreadOnly}
            data-testid="coord-notifications-unread-only"
          />
          <label
            htmlFor="unread-only"
            className="text-xs text-muted-foreground"
          >
            unread<span className="hidden sm:inline"> only</span>
          </label>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => {
            setMarkAsk({
              ids: filterActive ? loadedUnreadIds : null,
              count: markAllCount,
              notLoaded: filterActive ? null : notLoadedCount,
            });
            setConfirmMarkAll(true);
          }}
          disabled={markAllDisabled || marking !== null}
          title={markAllTitle}
          aria-label={markAllLabel}
          data-testid="coord-notifications-mark-all-read"
          data-mark-all-scope={filterActive ? "loaded" : "everything"}
        >
          <CheckCheck className="h-3 w-3" />
          <span className="ml-1 hidden sm:inline">{markAllLabel}</span>
        </Button>
        <Button
          {...NAVIGATION_ONLY_PROPS}
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => fetchHead(false)}
          aria-label="Refresh"
          title="Refresh"
          data-testid="coord-notifications-refresh"
        >
          <RefreshCw className="h-3 w-3" />
        </Button>
      </div>

      <ConfirmDestructiveDialog
        open={confirmMarkAll}
        onOpenChange={setConfirmMarkAll}
        testId="coord-notifications-mark-all-confirm"
        title={
          markAsk.count === null
            ? "Mark everything unread as read?"
            : markAsk.routine
              ? `Mark ${markAsk.count.toLocaleString("en-US")} routine ${markAsk.count === 1 ? "event" : "events"} as read?`
              : markAsk.ids
                ? `Mark the ${markAsk.count.toLocaleString("en-US")} shown as read?`
                : `Mark all ${markAsk.count.toLocaleString("en-US")} unread as read?`
        }
        description={
          <>
            {markAsk.notLoaded !== null && markAsk.notLoaded > 0 && (
              <p>
                {markAsk.notLoaded.toLocaleString("en-US")} of them are older
                than this list, so they were never sorted here.
              </p>
            )}
            <p>
              They stay in the list when &quot;unread only&quot; is off. They
              cannot be made unread again.
            </p>
          </>
        }
        confirmLabel={
          markAsk.ids ? `Mark ${markAsk.ids.length} read` : "Mark all read"
        }
        onConfirm={() => {
          setConfirmMarkAll(false);
          void markRead(
            markAsk.ids ? { notification_ids: markAsk.ids } : MARK_ALL,
            true
          );
        }}
      />

      {/* Callers supply the whole sentence — a mark-read rejection is not
          a "failed to load". */}
      {error && <p className="text-sm text-destructive">{error}</p>}

      {linkedRef && (
        <p
          className="text-sm text-muted-foreground"
          data-testid="coord-notifications-linked-ref"
        >
          {linkedRefNotice(linkedRefState)}
          {linkedFindingHref && (
            <>
              {" "}
              <Link
                href={linkedFindingHref}
                className="underline underline-offset-2"
                data-testid="coord-notifications-linked-finding"
              >
                Open the finding
              </Link>
            </>
          )}
        </p>
      )}

      {migrationPending ? (
        // Quiet degrade — the table does not exist in coord yet.
        <p
          className="text-sm italic text-muted-foreground"
          data-testid="coord-notifications-pending"
        >
          Notifications are not available yet.
        </p>
      ) : (
        <>
          {sections.length === 0 && (
            <RecordList
              items={[]}
              itemKey={() => ""}
              renderRow={() => null}
              // R6 applied to a list: an in-flight FIRST read renders
              // skeletons, never an empty list claiming there is nothing. A
              // later poll that fails leaves the rows we have.
              loaded={!(loading && rows.length === 0)}
              skeletonRows={8}
              empty={
                feedUnknown ? (
                  // R6 at the slot where the claim is actually made in words —
                  // the shape `/spawn`, `/plans` and `/agents/[agent_id]`
                  // already carry. With the read failed and nothing retained,
                  // "nothing unread" is a statement about coord's availability
                  // wearing the clothes of a statement about the feed.
                  <p
                    className="text-sm italic text-muted-foreground"
                    data-testid="coord-notifications-unknown"
                  >
                    Could not read the feed — whether anything is waiting for
                    you is unknown, not none.
                  </p>
                ) : (
                  <p className="text-sm italic text-muted-foreground">
                    {nextCursor
                      ? "Everything loaded is read. Older unread events are not loaded yet."
                      : unreadOnly
                        ? "Nothing unread."
                        : "No notifications matching filters."}
                  </p>
                )
              }
            />
          )}
          {sections.map((section) => {
            const { title, hint } = SECTION_TEXT[section.id];
            const ids = section.groups.flatMap((g) =>
              g.rows.map((n) => n.notification_id)
            );
            return (
              <section
                key={section.id}
                aria-label={title}
                data-testid={`coord-notifications-section-${section.id}`}
                className="space-y-1.5"
              >
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <h2 className="text-sm font-semibold">{title}</h2>
                  <span className="font-mono text-xs text-muted-foreground">
                    {section.count.toLocaleString("en-US")}
                  </span>
                  {hint && (
                    <span className="hidden text-xs text-muted-foreground sm:inline">
                      {hint}
                    </span>
                  )}
                  {section.id === "routine" && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="ml-auto"
                      onClick={() => {
                        setMarkAsk({
                          ids,
                          count: ids.length,
                          notLoaded: null,
                          routine: true,
                        });
                        setConfirmMarkAll(true);
                      }}
                      // While older pages load this set is still growing.
                      disabled={marking !== null || loadingMore !== null}
                      data-testid="coord-notifications-mark-routine-read"
                    >
                      <CheckCheck className="mr-1 h-3 w-3" />
                      Mark {section.count.toLocaleString("en-US")} routine read
                    </Button>
                  )}
                </div>
                <RecordList
                  items={section.groups}
                  // A lone event is keyed on its own id, which is what a
                  // `?ref=` link and the opened state name it by.
                  itemKey={(g) =>
                    g.title === null ? g.rows[0]!.notification_id : g.key
                  }
                  expandedKey={shownGroup}
                  onExpandedKeyChange={(key) => {
                    setOpenGroup(key);
                    setOpenRow(null);
                  }}
                  renderRow={(g, ctx) => {
                    const only = g.rows[0]!;
                    return g.title === null ? (
                      <NotificationRow
                        notification={only}
                        expanded={openRow === only.notification_id}
                        onToggle={() => {
                          setOpenGroup(null);
                          setOpenRow((open) =>
                            open === only.notification_id
                              ? null
                              : only.notification_id
                          );
                        }}
                        onMarkRead={() =>
                          markRead({ notification_ids: [only.notification_id] })
                        }
                        markPending={marking === only.notification_id}
                      />
                    ) : (
                      <NotificationGroupRow
                        group={{ ...g, title: g.title }}
                        expanded={ctx.expanded}
                        onToggle={ctx.onToggle}
                        openRow={openRow}
                        onOpenRowChange={(id) => {
                          // Closing the event leaves its fold open.
                          setOpenGroup(g.key);
                          setOpenRow(id);
                        }}
                        onMarkRead={(groupIds, bulk) =>
                          markRead({ notification_ids: groupIds }, bulk)
                        }
                        marking={marking}
                        bulkDisabled={loadingMore !== null}
                      />
                    );
                  }}
                />
              </section>
            );
          })}
          {nextCursor && rows.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                {...NAVIGATION_ONLY_PROPS}
                variant="outline"
                size="sm"
                onClick={() => loadOlder(false)}
                disabled={loadingMore !== null}
                data-testid="coord-notifications-load-more"
              >
                {loadingMore === "page"
                  ? "Loading…"
                  : `Load ${PAGE_SIZE} older`}
              </Button>
              <Button
                {...NAVIGATION_ONLY_PROPS}
                variant="outline"
                size="sm"
                onClick={() => loadOlder(true)}
                disabled={loadingMore !== null}
                data-testid="coord-notifications-load-all"
              >
                {loadingMore === "all"
                  ? `Loading… ${rows.length.toLocaleString("en-US")} so far`
                  : "Load and sort everything older"}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
