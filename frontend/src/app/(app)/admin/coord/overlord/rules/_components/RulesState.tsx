"use client";

import { HealthStrip } from "@/components/console";
import { clock } from "../../_lib/words";
import type { RulesPage } from "../_hooks/useRulesPage";
import { stateLine } from "../_lib/stateLine";

/** Is something held up, what changed, and do the runs follow the rules. */
export function RulesState({ page }: { page: RulesPage }) {
  const { now, rules, waiting, open } = page;
  const { level, headline, detail } = stateLine(page, now);
  const [first] = waiting;
  return (
    <HealthStrip
      level={level}
      headline={headline}
      detail={
        rules.readAt && (
          <>
            {detail.join(" ")} {/* Every minute: nobody wants to hear it. */}
            <span aria-live="off">As of {clock(rules.readAt, now)}.</span>
          </>
        )
      }
      badges={
        first && [
          {
            key: "waiting",
            label: "show it",
            tone: "attention",
            onClick: () => open(first),
            navigationOnly: true,
            title: `Go to “${first.title}”`,
          },
        ]
      }
      data-testid="overlord-rules-state"
    />
  );
}
