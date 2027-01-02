"use client";

import type { ReactNode } from "react";
import type { ActivityPage } from "../_hooks/useActivityPage";
import { listElement, type ClosedList, type Line } from "../_lib/lists";
import { ClosedLine } from "./ClosedLine";
import { LineList } from "./LineList";

/** One list of sessions that stands closed under one line. */
export function ClosedGroup({
  list,
  label,
  lines,
  page,
  children,
}: {
  list: ClosedList;
  label: string;
  lines: readonly Line[];
  page: ActivityPage;
  /** What stands above the list. */
  children?: ReactNode;
}) {
  return (
    <div id={listElement(list)} className="scroll-mt-4">
      <ClosedLine
        data-testid={`overlord-activity-group-${list}`}
        label={label}
        open={page.boxes[list] ?? false}
        onOpenChange={(open) => page.setBox(list, open)}
      >
        {children}
        <LineList list={list} lines={lines} page={page} />
      </ClosedLine>
    </div>
  );
}
