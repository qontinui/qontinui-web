"use client";

/**
 * Follow-ups under the plan that left them. A note is written for the agent that
 * will do the work; the plan's title says in words what it is about, once for
 * all it left. One row is open at a time over all groups.
 */

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { RecordList, type RecordListRenderContext } from "@/components/console";
import { planTitle } from "../plans/planList";
import { groupByOrigin, type OpenFollowup } from "./followupStatus";
import { waitingText } from "./followupText";

export function FollowupGroups({
  items,
  waiting,
  keepOrder = false,
  renderRow,
  loaded = true,
  skeletonRows,
  empty = null,
}: {
  items: readonly OpenFollowup[];
  /** These are not picked up: say how long they wait. */
  waiting: boolean;
  /** The order of the rows matters more than one heading per plan. */
  keepOrder?: boolean;
  renderRow: (f: OpenFollowup, ctx: RecordListRenderContext) => ReactNode;
  loaded?: boolean;
  skeletonRows?: number;
  empty?: ReactNode;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const list = (rows: OpenFollowup[]) => (
    <RecordList
      items={rows}
      itemKey={(f) => f.edge_id}
      loaded={loaded}
      skeletonRows={skeletonRows}
      empty={empty}
      expandedKey={openKey}
      onExpandedKeyChange={setOpenKey}
      renderRow={renderRow}
    />
  );
  if (!loaded || items.length === 0) return list([]);

  return (
    <div className="space-y-4">
      {groupByOrigin(items, keepOrder).map(({ key, from, items: rows }) => {
        const title = planTitle(from.from_title, from.from_slug);
        const facts = [
          ...(rows.length > 1 ? [`${rows.length} here`] : []),
          ...(waiting ? [waitingText(rows)] : []),
        ];
        return (
          <section
            key={key}
            className="space-y-1.5"
            data-testid="coord-followup-group"
          >
            <h3 className="text-sm [overflow-wrap:anywhere]">
              <span className="text-xs text-muted-foreground">Left by: </span>
              {from.from_kind === "plan" ? (
                <Link
                  href={`/admin/coord/plans?q=${encodeURIComponent(from.from_slug)}`}
                  className="underline-offset-2 hover:underline"
                >
                  {title}
                </Link>
              ) : (
                title
              )}
              {facts.length > 0 && (
                <span className="text-xs text-muted-foreground">
                  {" · "}
                  {facts.join(" · ")}
                </span>
              )}
            </h3>
            {list(rows)}
          </section>
        );
      })}
    </div>
  );
}
