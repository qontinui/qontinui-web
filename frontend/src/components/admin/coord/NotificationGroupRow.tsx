"use client";

/**
 * NotificationGroupRow — repeats of one event as one line, opening to the list.
 *
 * Plan `2027-01-01-ux-operator-pages-batch-1` phase 5. The line is a
 * `<RecordRow>` and the body continues its border the way `<RecordDetail>`
 * does, so a folded line and a single event read as one list. The body renders
 * only while open, and in steps: a fold can hold thousands of events.
 */

import { useState } from "react";
import { CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  NAVIGATION_ONLY_PROPS,
  RecordList,
  RecordRow,
  absoluteTime,
  relativeTime,
} from "@/components/console";
import { NARROW_ROW_WRAP, NotificationRow } from "./NotificationRow";
import type { NotificationGroup } from "./notificationGroups";
import { isUnread } from "./notificationStatus";

const STEP = 20;

export function NotificationGroupRow({
  group,
  expanded,
  onToggle,
  openRow,
  onOpenRowChange,
  onMarkRead,
  marking,
  bulkDisabled,
}: {
  group: NotificationGroup & { title: string };
  expanded: boolean;
  onToggle: () => void;
  /** The opened event inside this fold (one on the whole page). */
  openRow: string | null;
  onOpenRowChange: (id: string | null) => void;
  /** Mark exactly these events read. */
  onMarkRead: (ids: string[], bulk: boolean) => void;
  /** The id being marked, `"all"` for a bulk request, or `null`. */
  marking: string | null;
  /** True while older pages load: the fold would grow under the button. */
  bulkDisabled: boolean;
}) {
  const [limit, setLimit] = useState(STEP);
  // A linked or opened event is never hidden behind "Show more".
  const openIndex = group.rows.findIndex((n) => n.notification_id === openRow);
  const shown = group.rows.slice(0, Math.max(limit, openIndex + 1));
  const hidden = group.rows.length - shown.length;
  const unreadIds = group.rows.filter(isUnread).map((n) => n.notification_id);
  const newest = group.rows[0]?.occurred_at;
  const line = group.context
    ? `${group.title} (${group.context})`
    : group.title;

  return (
    <RecordRow
      data-testid="coord-notification-group"
      expanded={expanded}
      onToggle={onToggle}
      identity={group.rows.length}
      label={
        <span
          className={NARROW_ROW_WRAP}
          title={line}
          data-testid="coord-notification-group-title"
        >
          {group.title}
          {group.context && (
            <span className="text-muted-foreground"> ({group.context})</span>
          )}
        </span>
      }
      time={
        <span
          className="shrink-0 text-xs tabular-nums text-muted-foreground"
          title={`Newest: ${absoluteTime(newest)}`}
        >
          {relativeTime(newest, { absent: "time unknown" })}
        </span>
      }
    >
      <div
        className="space-y-1.5 rounded-b-md border border-t-0 border-border bg-card p-2 sm:p-3"
        data-testid="coord-notification-group-body"
      >
        {unreadIds.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onMarkRead(unreadIds, true)}
            disabled={marking !== null || bulkDisabled}
            data-testid="coord-notification-group-mark-read"
          >
            <CheckCheck className="mr-1 h-3 w-3" />
            Mark these {unreadIds.length} read
          </Button>
        )}
        <RecordList
          items={shown}
          itemKey={(n) => n.notification_id}
          expandedKey={openRow}
          onExpandedKeyChange={onOpenRowChange}
          renderRow={(n, ctx) => (
            <NotificationRow
              notification={n}
              expanded={ctx.expanded}
              onToggle={ctx.onToggle}
              onMarkRead={() => onMarkRead([n.notification_id], false)}
              markPending={marking === n.notification_id}
            />
          )}
        />
        {hidden > 0 && (
          <Button
            {...NAVIGATION_ONLY_PROPS}
            variant="ghost"
            size="sm"
            onClick={() => setLimit(shown.length + STEP)}
            data-testid="coord-notification-group-more"
          >
            Show {Math.min(STEP, hidden)} more of {hidden}
          </Button>
        )}
      </div>
    </RecordRow>
  );
}
