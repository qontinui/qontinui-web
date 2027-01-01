"use client";

/**
 * The `/admin/coord/notifications` health strip, derived.
 *
 * **R1** — every number here is one the page ALREADY holds. `total` and
 * `unread_count` are server-computed scalars that arrive with the page of
 * rows; this module takes them as arguments and cannot fetch. Plan
 * `2026-08-16-coord-console-ui-unification-pipeline-style.md` Phase 3 Wave 5.
 *
 * ## Why this strip is never red or amber for a BACKLOG
 *
 * The obvious instinct is "N unread → amber". R3 forbids it, and the reasoning
 * is the style guide's own third case (*a real decision that is not blocking
 * anyone*): notifications are an APPEND-ONLY EVENT feed, the deliberate
 * counterpart to `/alerts`'s condition feed. Nothing is blocked by an unread
 * event and nothing decays while it sits — the page's own module doc says so.
 * Amber promises "something else will clear this", which is false; red claims
 * "act now", which is also false. So the backlog is stated as a COUNT, in
 * words, and the hue is left alone.
 *
 * ## What it IS loud about
 *
 * Not knowing, in all five of its shapes. `migrationPending` (coord answers
 * `503 schema_migration_pending` until the `coord.notifications` revision
 * deploys), a first read that failed, the pre-first-response state, **a read
 * that succeeded without carrying `unread_count`**, and **counts left standing
 * by a poll that has since stopped succeeding** are all *we cannot tell you
 * what happened while you were away* — R3's ignorance floor, the same amber
 * `attentionOf` defaults to and the same discipline that makes an unfetched
 * count render `–` rather than `0`.
 *
 * The last two are the ones this module originally missed, and they are missed
 * in opposite directions:
 *
 *  - `loaded && unreadCount === null` is a REACHABLE pair, not a
 *    contradiction, and collapsing it with `?? 0` made the strip claim
 *    "Nothing unread" beside a badge that said `–`. A fabricated fact.
 *  - `loaded && failed` left a green "137 unread events" sitting above the
 *    page's own "Failed to load…" line, because the old input said `failed`
 *    only when NOTHING had ever loaded. A stale fact, reported as current.
 *
 * Both are the same error — the strip stating more than it knows — so both get
 * the same colour and a sentence naming which one it is.
 */

import type { HealthBadge, HealthStripLevel } from "@/components/console";
import { readIsUnknown } from "@/components/console";

export interface NotificationsHealth {
  level: HealthStripLevel;
  headline: string;
  detail: string;
  badges: HealthBadge[];
  /**
   * Is the READ that delivered coord's scalars a current one?
   *
   * The strip is already the surface that decides this — it is what dashes the
   * badges and what says "these counts stopped updating" — so the answer is
   * published here rather than re-derived by each consumer. That is R6's
   * *import the predicate, do not re-spell it*, applied to the flag rather than
   * to the read: the mark-all tooltip had spelled it `!readFailed`, which is
   * three of the four ways a read can be uncurrent, and the missing one
   * (`migrationPending`) put a promise of "ALL 137 unread… cannot be undone"
   * directly under a strip rendering that same 137 as `–`.
   *
   * False in exactly the five arms below where the strip declines to speak for
   * the read: nothing was ever read, nothing has been read YET, the last read
   * failed (the counts are real but frozen), the last read SUCCEEDED and
   * carried no scalar (frozen just the same, for a different reason), or coord
   * has the routes and not the table.
   *
   * **Named for the READ, not for the counts** — which is what it was called
   * first, and which overpromised in exactly the way this module exists to
   * stop. A current read can still carry a `null` `unread_count`: the FIRST
   * read to answer without one is current (nothing is failing, and nothing
   * earlier has gone out of date), and takes the arm below headlined "The
   * unread count did not come back". So the two questions stay independent and
   * a consumer that needs a number must ask BOTH: this flag, and then the
   * scalar itself. A field named for the counts invites
   * `health.readIsCurrent ? unreadCount! : …`, and the type would not stop it.
   *
   * `scalarStale` is the OTHER half of that and does not collapse the two
   * questions back together: it is not "the scalar is missing", it is "a read
   * that used to carry it has stopped", which is a fact about the READ. The
   * distinction is load-bearing rather than pedantic — an audit briefly wired
   * the page to raise the flag on the first scalar-less read too, which made
   * the "did not come back" arm unreachable and put *"no longer"* and *"since"*
   * in front of an operator who had never had a good read.
   */
  readIsCurrent: boolean;
}

export interface NotificationsHealthInput {
  /** coord's server-computed unread scalar. `null` = not answered yet. */
  unreadCount: number | null;
  /**
   * coord's server-computed total scalar. `null` = not answered yet.
   * `undefined` = not shown: in the unread-only view coord counts the unread
   * rows, so "5,920 total" would only repeat the unread badge.
   */
  total: number | null | undefined;
  /** True once a read has SUCCEEDED — never merely "a read finished". */
  loaded: boolean;
  /**
   * The most recent SUCCESSFUL read carried no `unread_count`, while an
   * earlier one did.
   *
   * The third way a scalar stops being current, and the one this module shipped
   * blind to. `failed` covers a read that did not land; the `unreadCount ==
   * null` arm below covers a scalar that has NEVER arrived. Neither covers the
   * pair in between, which `page.tsx` produces on its own: `applyEnvelope`
   * writes a scalar only `if (typeof … === "number")` and otherwise leaves the
   * previous value standing, while `setLoaded(true)` fires on any successful
   * GET. So a coord build that stops carrying the field — the same degrade this
   * module argues is reachable two hundred lines down — leaves `loaded` true,
   * `failed` false and a frozen number in state, and the strip painted GREEN
   * over it: "7 unread events / nothing is blocked by these". The mark-all
   * tooltip then promised all seven.
   *
   * Found by auditing the nav badge, which polls the same route and had the
   * identical hole — so the fix landed there first and the page was briefly the
   * less careful of the two surfaces reading one scalar.
   */
  scalarStale: boolean;
  /** coord has the routes but not the table yet. */
  migrationPending: boolean;
  /**
   * The MOST RECENT feed read failed — not "a read has ever failed", and not
   * "something on this page errored".
   *
   * Crossed with `loaded` this is a two-arm split, and both arms are amber for
   * different reasons:
   *
   * | `loaded` | `failed` | what the strip owes the operator |
   * |---|---|---|
   * | false | true | nothing was ever read — the counts are UNKNOWN, `–` |
   * | true  | true | the counts we hold are from an EARLIER read and may be out of date |
   *
   * The second arm is the one a `loading`-shaped flag cannot express, and the
   * one this page shipped without: a poll that fails after a good first load
   * leaves real numbers on screen with nothing saying they stopped moving.
   *
   * The first arm is spelled by the console's shared `readIsUnknown`, not here
   * — the page's `empty=` slot has to reach the same verdict from the same two
   * booleans, and one imported predicate is the only way that stays true.
   */
  failed: boolean;
  /**
   * What the page sorted out of the rows it holds. Absent while a filter is on
   * or nothing is loaded; the headline is then the plain count. Plan
   * `2027-01-01-ux-operator-pages-batch-1` phase 5.
   */
  sorted?: {
    /** Unread events in "Look first". */
    look: number;
    /** Unread events loaded, and so sorted. */
    loaded: number;
    /** The oldest loaded one, ready to print; `null` when it has no time. */
    since: string | null;
  };
}

/** Counts here reach thousands; grouped digits are read at a glance. */
function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

/**
 * The strip's sentence once the loaded rows are sorted. The scope is IN the
 * headline: a small count that silently covered one day of a seven-week
 * backlog would reassure about rows nobody has looked at.
 */
function sortedSentence(
  unreadCount: number,
  sorted: NonNullable<NotificationsHealthInput["sorted"]>
): { headline: string; detail: string } {
  const older = Math.max(0, unreadCount - sorted.loaded);
  const scope =
    older > 0
      ? `in the newest ${formatCount(sorted.loaded)}`
      : `in ${formatCount(sorted.loaded)} unread`;
  return {
    headline:
      sorted.look > 0
        ? `${formatCount(sorted.look)} to look at first ${scope}`
        : `Nothing to look at first ${scope}`,
    detail:
      older > 0
        ? `${sorted.since ? `back to ${sorted.since}; ` : ""}${formatCount(older)} older not sorted yet`
        : "all unread events are sorted below",
  };
}

/**
 * The two badges, for any pair of scalars — including the pair we do not have.
 *
 * They carry the page's FROZEN authored testids
 * (`coord-notifications-unread-count`, `coord-notifications-total`) — they were
 * on the `<Badge>`s in the deleted `<CardTitle>` and this is where those counts
 * moved (D4a). Every branch below emits BOTH, including the unknown ones, so a
 * consumer that looks them up finds a dash rather than nothing: an absent
 * element and a `0` are the two answers this page must never give for a count
 * it does not have.
 *
 * `<HealthStrip>` renders `badge.label` verbatim, so a `null` label would
 * render NOTHING rather than `–` — which is why the dash is spelled into the
 * label here rather than left to the strip.
 *
 * The label reads `"137 unread"` rather than `"unread 137"` — the word order
 * the deleted `<CardTitle>` badges used, and the one
 * `notifications/page.test.tsx` asserts by text. The strip's own convention is
 * label-then-number, so this is a deliberate exception in service of a frozen
 * contract, not an oversight.
 *
 * The two scalars are INDEPENDENT: coord can answer with one and not the
 * other, and each renders what is known about itself. A shared "both are
 * unknown" badge pair would throw away a `total` we actually hold.
 */
function countBadges(
  unreadCount: number | null,
  total: number | null | undefined
): HealthBadge[] {
  const badges: HealthBadge[] = [
    {
      key: "unread",
      label: <>{unreadCount == null ? "–" : formatCount(unreadCount)} unread</>,
      tone: unreadCount != null && unreadCount > 0 ? "default" : "muted",
      "data-testid": "coord-notifications-unread-count",
    },
  ];
  if (total !== undefined) {
    badges.push({
      key: "total",
      label: <>{total === null ? "–" : formatCount(total)} total</>,
      tone: "muted",
      "data-testid": "coord-notifications-total",
    });
  }
  return badges;
}

/**
 * The one spelling of "the read behind these scalars is current".
 *
 * Structural rather than parallel: the deriver below branches on it, so the
 * four uncurrent arms cannot drift away from the predicate the rest of the page
 * reads off `health.readIsCurrent`. Written as the positive because that is the
 * question a consumer actually asks before spending a number.
 */
function readIsCurrent(input: NotificationsHealthInput): boolean {
  return (
    input.loaded &&
    !input.migrationPending &&
    !input.failed &&
    !input.scalarStale
  );
}

export function deriveNotificationsHealth(
  input: NotificationsHealthInput
): NotificationsHealth {
  const { unreadCount, total, loaded, migrationPending, failed, scalarStale } =
    input;
  /**
   * Nothing has been read, or what was read cannot be trusted — neither scalar
   * is reportable, so neither is reported.
   */
  const unknownBadges = countBadges(
    null,
    total === undefined ? undefined : null
  );

  // Four ways for the read not to be current, each owed its own sentence — but
  // ONE predicate deciding that none of them may be quoted as current.
  if (!readIsCurrent(input)) {
    if (migrationPending) {
      return {
        level: "amber",
        headline: "Notifications are not available yet",
        detail: "coord has the routes but not the table — this is not an error",
        badges: unknownBadges,
        readIsCurrent: false,
      };
    }
    // Arm 1 of the split, through the console's SHARED predicate rather than a
    // fourth spelling of it. `readFailure.ts` exists because the strip and the
    // page's `empty=` slot have to agree about the same read, and a hand-rolled
    // `failed && !loaded` here would be the drift that module was written to
    // stop — invisible precisely because both spellings look right. The three
    // console surfaces that grew this arm before us (`/plans`, `/spawn`,
    // `/agents/[agent_id]`) call the same function.
    if (readIsUnknown(loaded, failed)) {
      return {
        level: "amber",
        headline: "Could not read the feed",
        detail: "what happened while you were away is UNKNOWN, not nothing",
        badges: unknownBadges,
        readIsCurrent: false,
      };
    }
    if (failed) {
      // Arm 2 of the split: we DID read once, and the numbers on screen are
      // from that read. They are real, so they are shown — but they stopped
      // moving, and only the strip can say so. Reporting them silently is the
      // same confident-false-claim as `?? 0`, made with a stale fact instead of
      // a fabricated one. Shown here, and still not quotable ELSEWHERE: this is
      // the arm that made the mark-all tooltip grow its own guard.
      return {
        level: "amber",
        headline: "These counts stopped updating",
        detail:
          "the feed could not be re-read — what has arrived since the last good read is UNKNOWN",
        badges: countBadges(unreadCount, total),
        readIsCurrent: false,
      };
    }
    if (scalarStale) {
      // The read LANDED and brought no scalar, so the numbers on screen are
      // from an earlier one. Same shape as the arm above — real numbers, shown,
      // and not quotable elsewhere — and a different sentence, because the
      // remedy is different: nothing here is failing, coord has simply stopped
      // answering with this field, and telling the operator the feed could not
      // be re-read would send them after an outage that is not happening.
      return {
        level: "amber",
        headline: "These counts stopped updating",
        detail:
          "the counts are no longer being refreshed — the reads are landing without them, so what has arrived since is UNKNOWN",
        badges: countBadges(unreadCount, total),
        readIsCurrent: false,
      };
    }
    // Only `!loaded` is left: not pending, not failed, and not current.
    return {
      level: "amber",
      headline: "Waiting for coord…",
      detail: "counts appear once the feed answers",
      badges: unknownBadges,
      readIsCurrent: false,
    };
  }

  /**
   * A read SUCCEEDED and still did not carry `unread_count`.
   *
   * This is not the same state as `!loaded`, and it is the one the first cut of
   * this module got wrong: it wrote `unreadCount ?? 0`, so the badge said `–`
   * while the headline one element to its left said *"Nothing unread"* and the
   * detail said *"you have seen everything coord recorded"*. The strip made two
   * incompatible claims at once, and the confident one was the false one.
   *
   * It is reachable rather than theoretical. `notifications/page.tsx`'s
   * `applyEnvelope` writes each scalar only `if (typeof … === "number")` — it
   * treats an absent one as UNKNOWN and leaves the previous value standing —
   * while `setLoaded(true)` fires on any successful GET. An envelope missing
   * the scalar (a coord build that predates it, a partial degrade) therefore
   * lands here with `loaded` true and `unreadCount` still `null`.
   *
   * So it takes the same arm as every other *we cannot tell you what happened
   * while you were away* state: amber, and say which. `total` is reported if we
   * DO have it — one missing scalar does not make the other unknown.
   */
  if (unreadCount == null) {
    return {
      level: "amber",
      headline: "The unread count did not come back",
      detail:
        "the feed answered but without an unread count — how much you have not seen is UNKNOWN, not zero",
      badges: countBadges(null, total),
      // The read IS current — coord answered, just without this scalar. Saying
      // `false` here would blame the read for a gap in the envelope and make
      // this indistinguishable from an outage when there is not one. The
      // consumer's second question, `unreadCount != null`, is what withholds
      // the figure — and it is answered independently, right here in `badges`.
      readIsCurrent: true,
    };
  }

  const sentence =
    unreadCount > 0 && input.sorted && input.sorted.loaded > 0
      ? sortedSentence(unreadCount, input.sorted)
      : null;
  return {
    // Green even with a backlog — see the module doc. An event nobody is
    // blocked on does not get to spend amber.
    level: "green",
    headline:
      sentence?.headline ??
      (unreadCount > 0
        ? `${formatCount(unreadCount)} unread event${unreadCount === 1 ? "" : "s"}`
        : "Nothing unread"),
    detail:
      sentence?.detail ??
      (unreadCount > 0
        ? "nothing is blocked by these — they are what happened while you were away"
        : "you have seen everything coord recorded"),
    badges: countBadges(unreadCount, total),
    readIsCurrent: true,
  };
}
