"use client";

import { HealthStrip, type HealthBadge } from "@/components/console";
import type { ActivityPage } from "../_hooks/useActivityPage";
import { LIST_HEADINGS, type ListName } from "../_lib/lists";
import { listCounts } from "../_lib/listWords";
import { atLeast, countsSentence, stateLine } from "../_lib/stateLine";
import { NotRead } from "./NotRead";

const TONES: Partial<Record<ListName, HealthBadge["tone"]>> = {
  needs_you: "attention",
  may_need_you: "waiting",
};

/**
 * Does anything need you, does the overlord work, and how old is what you see. Each
 * list below has a number here that leads to it; on a phone one sentence has them all.
 */
export function StateStrip({ page }: { page: ActivityPage }) {
  const { activity, error, technical, now, phone } = page;
  const { level, headline, detail, read } = stateLine(
    activity,
    error !== null,
    now
  );
  const counts = phone && activity && countsSentence(activity);
  const words = [counts, ...detail].filter(Boolean).join(" ");
  const badges =
    activity && !phone
      ? listCounts(activity, page.groups, page.filter, page.followUps).map(
          ({ list, count }): HealthBadge => ({
            key: list,
            label: `${LIST_HEADINGS[list].toLowerCase()} ${atLeast(activity)}${count.toLocaleString("en-GB")}`,
            tone: TONES[list] ?? "muted",
            onClick: () => page.showList(list),
            navigationOnly: true,
            title: `Go to “${LIST_HEADINGS[list]}”`,
          })
        )
      : [];
  return (
    <div className="space-y-2">
      <HealthStrip
        level={level}
        headline={headline}
        detail={
          (words || read) && (
            <>
              {words} {/* Every minute: nobody wants to hear it. */}
              <span aria-live="off">{read}</span>
            </>
          )
        }
        badges={badges}
        data-testid="overlord-activity-state"
      />
      {error !== null && (
        <NotRead
          id="overlord-activity-read-again"
          what={technical === null ? undefined : error}
          why={technical ?? error}
          onAgain={page.refresh}
        />
      )}
    </div>
  );
}
