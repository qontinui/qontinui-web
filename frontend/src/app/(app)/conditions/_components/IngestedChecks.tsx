"use client";

/**
 * The checks of an ingested group, read-only (plan
 * `2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
 * Phase 14, step 4). An ingested group's checks are its source's
 * definitions — a product repo's acceptance criteria — so this page offers no
 * edit, add, move, reorder or delete; coord refuses each with 409
 * `group_is_ingested` anyway. Each check is shown by its id (`AC-…`) with its
 * criterion text, and its history is one disclosure away.
 */

import { useState } from "react";
import { ChevronDown, ChevronRight, History } from "lucide-react";
import { CheckHistory } from "./CheckHistory";
import type { CheckHistoryResponse, Condition } from "../types";

interface IngestedChecksProps {
  conditions: Condition[];
  loadHistory: (conditionId: string) => Promise<CheckHistoryResponse | null>;
}

export function IngestedChecks({
  conditions,
  loadHistory,
}: IngestedChecksProps) {
  if (conditions.length === 0) {
    return (
      <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">
        No checks yet: coord has not read a criterion from this source.
      </p>
    );
  }
  return (
    <ul className="space-y-2" data-testid="ingested-checks">
      {conditions.map((c) => (
        <IngestedCheckRow
          key={c.condition_id}
          condition={c}
          loadHistory={loadHistory}
        />
      ))}
    </ul>
  );
}

function IngestedCheckRow({
  condition,
  loadHistory,
}: {
  condition: Condition;
  loadHistory: IngestedChecksProps["loadHistory"];
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-lg border border-border bg-card px-3 py-2">
      <button
        type="button"
        className="flex w-full items-start gap-2 text-left"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={open ? "Hide this check's history" : "Show this check's history"}
      >
        {open ? (
          <ChevronDown className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          {condition.external_ref ?? "id not served"}
        </span>
        <span className="min-w-0 flex-1 text-sm">{condition.text}</span>
        <History className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {open && (
        <div className="mt-2 pl-6">
          <CheckHistory
            conditionId={condition.condition_id}
            loadHistory={loadHistory}
          />
        </div>
      )}
    </li>
  );
}
