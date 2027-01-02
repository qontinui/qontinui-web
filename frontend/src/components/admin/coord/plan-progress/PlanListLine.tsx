"use client";

/** One plan in a list. Opened, it says how the plan stands and links to it. */

import type { ReactNode } from "react";
import Link from "next/link";
import {
  RecordDetail,
  RecordRow,
  RowTime,
  StatusBadge,
} from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { planHref } from "./links";
import type { PlanLine } from "./planLine";
import { NarrowReason, RawNames } from "./planPageParts";
import { PLAN_STATE_PALETTE, planStatus } from "./planProgressStatus";

const NO_CHANGE = {
  label: "no change recorded",
  title: "Coord holds no change of this plan.",
};

function Tag({ children }: { children: string }) {
  return (
    <Badge
      variant="outline"
      className="shrink-0 text-[11px] font-normal text-muted-foreground"
    >
      {children}
    </Badge>
  );
}

export function PlanListLine({
  line,
  expanded,
  onToggle,
  rowKey,
  action,
  "data-testid": testId = "coord-plan-line",
}: {
  line: PlanLine;
  expanded: boolean;
  onToggle: () => void;
  rowKey?: string;
  /** Stands beside "Open the plan". */
  action?: ReactNode;
  "data-testid"?: string;
}) {
  const { badge, mark, reason, repos, missing, missingMore } = line;
  return (
    <RecordRow
      label={line.title}
      labelWrapsWhenOpen
      status={
        <>
          {badge && (
            <StatusBadge
              status={planStatus(badge)}
              palette={PLAN_STATE_PALETTE}
            />
          )}
          {mark && <Tag>{mark}</Tag>}
          {line.atWork && <Tag>a session is on it</Tag>}
          {repos.length > 0 && (
            <span
              className={cn(
                "shrink-0 text-xs text-muted-foreground",
                reason !== "" && "hidden @min-[70rem]/record-row:inline"
              )}
            >
              {repos.slice(0, 2).join(", ")}
              {repos.length > 2 && ` and ${repos.length - 2} more`}
            </span>
          )}
          {/* The whole of it stands in the opened line. */}
          {reason !== "" && (
            <NarrowReason>
              <span className="line-clamp-2">{reason}</span>
            </NarrowReason>
          )}
        </>
      }
      reason={reason || undefined}
      time={
        line.time && (
          <RowTime
            at={line.time.at}
            verb={line.time.was === "blocked" ? "Blocked" : "Changed"}
            prefix={`${line.time.was} `}
            absent={NO_CHANGE}
          />
        )
      }
      attention={badge ? planStatus(badge).attention : undefined}
      expanded={expanded}
      onToggle={onToggle}
      rowKey={rowKey}
      data-testid={testId}
    >
      <RecordDetail
        why={
          line.says.length + repos.length > 0 ? (
            <div className="space-y-1.5">
              {line.says.map((sentence) => (
                <p key={sentence} className="[overflow-wrap:anywhere]">
                  {sentence}
                </p>
              ))}
              {repos.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {repos.length === 1 ? "Repository" : "Repositories"}:{" "}
                  {repos.join(", ")}
                </p>
              )}
            </div>
          ) : undefined
        }
        problems={
          // One missing phase stands in the sentences already.
          missing.length + missingMore > 1 ? (
            <div className="space-y-1 text-sm">
              <p>Not confirmed:</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {missing.map((phase, i) => (
                  <li
                    key={`${i} ${phase}`}
                    className="[overflow-wrap:anywhere]"
                  >
                    {phase}
                  </li>
                ))}
                {missingMore > 0 && <li>{missingMore} more</li>}
              </ul>
            </div>
          ) : undefined
        }
        actions={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Link
              href={planHref(line.slug)}
              className="text-sm font-medium underline underline-offset-2"
            >
              Open the plan
            </Link>
            {action}
          </div>
        }
        raw={<RawNames>{line.slug}</RawNames>}
      />
    </RecordRow>
  );
}
