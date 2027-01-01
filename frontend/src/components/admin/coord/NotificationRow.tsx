"use client";

/**
 * NotificationRow — one `coord.notifications` event, one plain-language line.
 *
 * Plan `2026-08-05-coord-notifications-type-and-tab.md` Change 4, per the
 * SHARED UI CONVENTIONS in the sibling alerts plan: one row per event, one
 * scannable sentence, detail behind the click, and **no UUID in the default
 * view** (the id lives in the expanded panel, where it is a paste target).
 *
 * The row is a button so the whole line is the expand affordance — matching
 * `MergePipeline`'s `PipelineRowDisplay`. Detail is conditionally rendered,
 * so collapsing unmounts it rather than hiding it.
 *
 * Read state is the only row state: unread rows carry a dot and normal
 * foreground weight, read rows dim. There is no severity here — an event that
 * happened is not a condition that is true.
 *
 * ## Console primitives (Phase 3 Wave 5)
 *
 * Plan `2026-08-16-coord-console-ui-unification-pipeline-style.md` moved this
 * onto `<RecordRow>` / `<RecordDetail>`. It was ALREADY row-shaped and already
 * expanded in place — it landed from a sibling plan built to the same
 * conventions — so nothing about the shape changed. What changed is that it is
 * now the shared implementation rather than a second copy of it: the guide's
 * §6.4 rule is *a console page adds no new visual vocabulary; it composes
 * primitives*, and a hand-rolled row that merely happens to agree is exactly
 * the drift `statusRow.tsx`'s own module doc records ("two surfaces sharing
 * one PARAGRAPH had already drifted; two surfaces sharing one IMPLEMENTATION
 * cannot").
 *
 * **`<RecordRow>` has no status slot filled here, deliberately.** R3's palette
 * answers "who must act", and the answer for an append-only event feed is
 * "nobody" on every row. Painting a hue would spend the vocabulary on
 * something that is not a condition — so this surface ships no kind→attention
 * table, and there is nothing for `paletteDisagreements` to audit.
 *
 * **The mark-read button is a SIBLING of the row, not a slot inside it**, for
 * the reason the previous implementation already recorded: `<RecordRow>`
 * renders the whole line as one `<button>`, and a button nested in a button is
 * invalid HTML whose click would fold the row instead of marking it read.
 *
 * ## Sensitive agent actions say how they can be undone
 *
 * Plan `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
 * Phase 8. An `agent_took_sensitive_action` row is the feed's whole reason to
 * exist — an agent did something significant, permanent or sensitive — and
 * the one question the operator has about it is "can this be undone, and
 * how?". So "cannot be undone" is on the SCAN line, where it is rare and
 * decides what is read first; the two ways back are on most rows, so they are
 * said in the opened row, beside `detail.undo`, the concrete revert handle. A
 * row that states no reversibility says nothing about it, rather than a
 * default. Neither is repeated in the raw detail list below them.
 *
 * ## The scan line is short, the opened row is complete
 *
 * Plan `2027-01-01-ux-operator-pages-batch-1` phase 5. `notificationLine`
 * drops the wording every row repeats, so the opened row leads with coord's
 * whole sentence. Below 45rem of ROW width the line wraps to at most three
 * lines, and down to 36rem the kind label goes away: it used to take the
 * whole row and the sentence had no width at all (served policy
 * `ux-priorities` `no-widget-may-hide-identifying-text`). Under 36rem
 * `<RecordRow>` puts the kind on a line below the sentence, so it is back.
 *
 * Every authored `data-testid` is carried across unchanged (D4a):
 * `coord-notification-row`, `-unread-dot`, `-summary`, `-mark-read`,
 * `-detail`, `-link`, `-id`, `-device-id`, plus `row-time`, and the
 * `data-notification-kind` / `data-notification-unread` attributes.
 */

import type { ReactNode } from "react";
import Link from "next/link";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { findingHref } from "@/app/(app)/admin/coord/findings/_lib/findingStatus";
import {
  NAVIGATION_ONLY_PROPS,
  RecordDetail,
  RecordRow,
  relativeTime,
} from "@/components/console";
import { documentHref, notificationLine } from "./notificationGroups";
import {
  type CoordNotificationRow,
  detailActor,
  humanKind,
  isUnread,
  notificationHeadline,
  notificationSubject,
  sensitiveActionFacts,
} from "./notificationStatus";

/** Detail keys a sensitive-action row renders in their own slots. */
const SENSITIVE_DETAIL_KEYS: ReadonlySet<string> = new Set([
  "reversible",
  "undo",
]);

/** Absent/unparseable timestamps render as UNKNOWN, never as a blank. */
const TIME_UNKNOWN = "time unknown";

function absoluteTime(iso: string | null | undefined): string {
  if (!iso) return TIME_UNKNOWN;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? TIME_UNKNOWN : d.toLocaleString();
}

/**
 * The row's relative time.
 *
 * `relativeTime` answers "never" for a null input, which is the right word for
 * a *last-seen* field and the wrong one here: a notification is an event that
 * by definition happened, so "never occurred" is a contradiction, and it also
 * disagreed with the tooltip's "time unknown" on the very same element. Both
 * now say UNKNOWN — a missing `occurred_at` is a payload gap, not a fact about
 * the world.
 */
function rowTimeLabel(iso: string | null | undefined): string {
  if (!iso) return TIME_UNKNOWN;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? TIME_UNKNOWN : relativeTime(iso);
}

/** Detail payload as label/value pairs. Objects and arrays are JSON-rendered
 *  rather than dropped — this panel is the debugging surface. `omit` names
 *  keys the row already renders in their own slot. */
function DetailEntries({
  detail,
  omit,
}: {
  detail: Record<string, unknown>;
  omit?: ReadonlySet<string>;
}) {
  const entries = Object.entries(detail).filter(([k]) => !omit?.has(k));
  if (entries.length === 0) return null;
  return (
    <dl className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-3 gap-y-1 text-xs">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground truncate">{k}</dt>
          <dd className="break-words text-foreground/90">
            {typeof v === "object" && v !== null
              ? JSON.stringify(v)
              : String(v)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The scan line's text: wraps (up to three lines) while the row is narrow, one
 * truncated line from 45rem of row width.
 */
export const NARROW_ROW_WRAP =
  "line-clamp-3 min-w-0 whitespace-normal break-words @min-[45rem]/record-row:block @min-[45rem]/record-row:truncate";

function DetailLink({
  href,
  testId,
  children,
}: {
  href: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="text-xs text-primary underline-offset-2 hover:underline"
      data-testid={testId}
    >
      {children}
    </Link>
  );
}

export function NotificationRow({
  notification,
  expanded,
  onToggle,
  onMarkRead,
  markPending = false,
}: {
  notification: CoordNotificationRow;
  expanded: boolean;
  onToggle: () => void;
  onMarkRead: () => void;
  markPending?: boolean;
}) {
  const unread = isUnread(notification);
  const line = notificationLine(notification);
  const subject = notificationSubject(notification);
  const document = documentHref(notification);
  const reasonRef = notification.detail?.["notification_ref"];
  const reasonHref =
    typeof reasonRef === "string" && reasonRef.trim()
      ? findingHref(reasonRef.trim())
      : null;
  const actor = detailActor(notification);
  const sensitive = sensitiveActionFacts(notification);
  const omitDetail = sensitive ? SENSITIVE_DETAIL_KEYS : undefined;
  const detailShown =
    notification.detail &&
    Object.keys(notification.detail).some((k) => !omitDetail?.has(k));
  const githubLink = notification.repo ? (
    <div className="text-xs">
      <a
        href={
          notification.pr_number != null
            ? `https://github.com/${notification.repo}/pull/${notification.pr_number}`
            : `https://github.com/${notification.repo}`
        }
        target="_blank"
        rel="noreferrer"
        className="text-primary underline-offset-2 hover:underline"
        data-testid="coord-notification-link"
      >
        {notification.pr_number != null
          ? `${notification.repo}#${notification.pr_number} on GitHub`
          : `${notification.repo} on GitHub`}
      </a>
    </div>
  ) : null;
  const wayBack =
    sensitive && (sensitive.undo || sensitive.reversibleLabel) ? (
      <div className="text-xs" data-testid="coord-notification-undo">
        {sensitive.reversibleLabel && (
          <span className="text-foreground/90">
            {sensitive.reversibleLabel.charAt(0).toUpperCase() +
              sensitive.reversibleLabel.slice(1)}
            .{" "}
          </span>
        )}
        {sensitive.undo && (
          <>
            <span className="text-muted-foreground">To undo: </span>
            <code className="break-all font-mono text-foreground/90">
              {sensitive.undo}
            </code>
          </>
        )}
      </div>
    ) : null;

  return (
    // The two `data-notification-*` attributes ride the wrapper rather than
    // the row: `<RecordRow>` deliberately forwards no arbitrary props, and
    // these are a frozen authored contract (D4a) even though nothing in `src/`
    // or `tests/` queries them today — an absent consumer is not permission to
    // drop an attribute a debugging session may be leaning on.
    <div
      className="flex items-start gap-2"
      data-notification-kind={notification.kind}
      data-notification-unread={unread ? "true" : "false"}
    >
      <div className="min-w-0 flex-1">
        <RecordRow
          data-testid="coord-notification-row"
          rowKey={notification.notification_id}
          expanded={expanded}
          onToggle={onToggle}
          className={cn(!unread && "opacity-70")}
          identity={
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                data-testid="coord-notification-unread-dot"
                className={cn(
                  "h-1.5 w-1.5 shrink-0 rounded-full",
                  unread ? "bg-primary" : "bg-transparent"
                )}
              />
              <span className="hidden @max-[36rem]/record-row:inline @min-[45rem]/record-row:inline">
                {humanKind(notification.kind)}
              </span>
            </span>
          }
          label={
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 @min-[45rem]/record-row:flex-nowrap">
              <span
                className={cn(
                  NARROW_ROW_WRAP,
                  !unread && "text-muted-foreground"
                )}
                title={notificationHeadline(notification)}
                data-testid="coord-notification-summary"
              >
                {line}
              </span>
              {sensitive?.scanLabel && (
                <span
                  className="shrink-0 rounded border border-border px-1.5 text-[11px] text-muted-foreground"
                  data-testid="coord-notification-reversible"
                  data-reversible={sensitive.reversible ?? undefined}
                >
                  {sensitive.scanLabel}
                </span>
              )}
            </span>
          }
          // Not said twice when the line already names it.
          reason={subject && !line.includes(subject) ? subject : undefined}
          reasonTestId="coord-notification-subject"
          time={
            <span
              data-testid="row-time"
              title={absoluteTime(notification.occurred_at)}
              className="shrink-0 text-xs tabular-nums text-muted-foreground"
            >
              {rowTimeLabel(notification.occurred_at)}
            </span>
          }
        >
          <RecordDetail
            data-testid="coord-notification-detail"
            why={
              <div className="space-y-1">
                <p
                  className="break-words"
                  data-testid="coord-notification-full-sentence"
                >
                  {notificationHeadline(notification)}
                </p>
                <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  <span>{absoluteTime(notification.occurred_at)}</span>
                  {actor && <span>by {actor}</span>}
                  {notification.read_at && (
                    <span>read {relativeTime(notification.read_at)}</span>
                  )}
                </div>
              </div>
            }
            actions={
              wayBack || githubLink || document || reasonHref ? (
                <>
                  {wayBack}
                  {(githubLink || document || reasonHref) && (
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      {document && (
                        <DetailLink
                          href={document}
                          testId="coord-notification-document-link"
                        >
                          Open the document
                        </DetailLink>
                      )}
                      {reasonHref && (
                        <DetailLink
                          href={reasonHref}
                          testId="coord-notification-reason-link"
                        >
                          Read the author&apos;s reason
                        </DetailLink>
                      )}
                      {githubLink}
                    </div>
                  )}
                </>
              ) : undefined
            }
            history={
              notification.detail && detailShown ? (
                <details data-testid="coord-notification-record">
                  <summary
                    {...NAVIGATION_ONLY_PROPS}
                    className="cursor-pointer text-xs text-muted-foreground"
                  >
                    Everything recorded
                  </summary>
                  <div className="pt-2">
                    <DetailEntries
                      detail={notification.detail}
                      omit={omitDetail}
                    />
                  </div>
                </details>
              ) : undefined
            }
            raw={
              /* R8/R5 — the only place ids are allowed: expanded, and
                 actionable — what you paste into a coord query or a bug
                 report. `device_id` is a first-class column on
                 `coord.notifications` specifically so it can be surfaced HERE
                 rather than smuggled into `summary`. */
              <dl className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-3 gap-y-1 font-mono text-[10px] text-muted-foreground/60">
                <dt>notification_id</dt>
                <dd className="break-all" data-testid="coord-notification-id">
                  {notification.notification_id}
                </dd>
                {notification.device_id && (
                  <>
                    <dt>device_id</dt>
                    <dd
                      className="break-all"
                      data-testid="coord-notification-device-id"
                    >
                      {notification.device_id}
                    </dd>
                  </>
                )}
              </dl>
            }
          />
        </RecordRow>
      </div>
      {unread && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onMarkRead}
          disabled={markPending}
          title="Mark read"
          aria-label="Mark read"
          data-testid="coord-notification-mark-read"
          className="h-[38px] shrink-0 px-2"
        >
          <Check className="h-3 w-3" />
        </Button>
      )}
    </div>
  );
}
