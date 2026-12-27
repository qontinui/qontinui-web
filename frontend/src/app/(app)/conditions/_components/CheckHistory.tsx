"use client";

/**
 * One check's results over time, newest first (plan
 * `2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
 * Phase 14, step 6). It answers "when did this check start failing, and at
 * which build?" (`/conditions` question `conditions.operator.2`).
 *
 * Each row shows the time, the build and its basis, the branch and the
 * verdict. An unknown verdict is neutral (the `StatusBadge` treatment); a
 * model's verdict is attention, never a pass or a fail. Where the check's
 * text digest changes between two runs a divider says so, because the two
 * sides checked different words. A cut list says it was cut.
 */

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { RefreshCw } from "lucide-react";
import { StatusBadge } from "./StatusBadge";
import {
  BuildLabel,
  UncalibratedBadge,
  fmtWhen,
  isUncalibrated,
  isVerdictStatus,
  oracleLabel,
  triggerIsDispatched,
} from "./facets";
import type { CheckHistoryResponse, CheckHistoryRun } from "../types";

interface CheckHistoryProps {
  conditionId: string;
  /** Resolves `null` when the read failed — rendered as a failure, not as no runs. */
  loadHistory: (conditionId: string) => Promise<CheckHistoryResponse | null>;
}

/** A verdict, as the history row renders it. */
function HistoryVerdict({ run }: { run: CheckHistoryRun }) {
  if (
    isVerdictStatus(run.verdict) &&
    isUncalibrated(run.oracle, run.calibrated, triggerIsDispatched(run.trigger))
  ) {
    return <UncalibratedBadge said={run.verdict} oracle={run.oracle} />;
  }
  return (
    <StatusBadge
      status={run.verdict}
      reason={run.unknown_code}
      detail={run.unknown_cause}
    />
  );
}

/**
 * For each row, whether the text it checked differs from the text the next
 * OLDER run with a known digest checked. A run that recorded no digest is
 * skipped rather than compared, so A, (none), B still marks the change, on
 * the newer side of the gap.
 */
function digestChanges(runs: CheckHistoryRun[]): boolean[] {
  const out = runs.map(() => false);
  let olderKnown: string | null = null;
  for (let i = runs.length - 1; i >= 0; i--) {
    const digest = runs[i]?.text_sha256 || null;
    if (digest === null) continue;
    out[i] = olderKnown !== null && digest !== olderKnown;
    olderKnown = digest;
  }
  return out;
}

export function CheckHistory({ conditionId, loadHistory }: CheckHistoryProps) {
  const [history, setHistory] = useState<CheckHistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    const data = await loadHistory(conditionId);
    if (request !== latest.current) return;
    setHistory(data);
    setFailed(data === null);
    setLoading(false);
  }, [conditionId, loadHistory]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="space-y-1.5" data-testid="check-history-loading">
        <Skeleton className="h-6 w-full" />
        <Skeleton className="h-6 w-3/4" />
      </div>
    );
  }

  if (failed || history === null) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span role="alert">
          Couldn’t load this check’s history, so whether it has results is
          unknown.
        </span>
        <Button variant="ghost" size="sm" onClick={() => void load()}>
          <RefreshCw className="size-3" />
          Retry
        </Button>
      </div>
    );
  }

  const runs = Array.isArray(history.runs) ? history.runs : [];
  const changes = digestChanges(runs);
  if (runs.length === 0) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid="check-history-empty"
      >
        No run yet: no result for this check has been recorded.
      </p>
    );
  }

  return (
    <div className="space-y-1.5" data-testid="check-history">
      <p className="text-[11px] text-muted-foreground">
        {oracleLabel(history.group?.oracle)} · newest first
      </p>
      <ol className="space-y-1">
        {runs.map((run, i) => {
          const changed = changes[i] ?? false;
          return (
            <Fragment key={run.run_id}>
              <li
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded border border-border px-2 py-1"
                data-testid="check-history-row"
              >
                <HistoryVerdict run={run} />
                <BuildLabel
                  sha={run.build_sha}
                  basis={run.build_sha_basis}
                  branch={run.branch}
                />
                <span className="ml-auto text-xs text-muted-foreground">
                  {fmtWhen(run.finished_at)}
                </span>
              </li>
              {changed && (
                <li
                  className="px-2 text-[11px] font-medium text-muted-foreground"
                  data-testid="check-history-text-changed"
                >
                  ↑ The criterion text changed here: runs above checked newer
                  words than runs below.
                </li>
              )}
            </Fragment>
          );
        })}
      </ol>
      {history.truncated && (
        <p
          className="text-[11px] text-muted-foreground"
          data-testid="check-history-truncated"
        >
          Showing the newest {runs.length} runs; older runs exist and are not
          shown.
        </p>
      )}
    </div>
  );
}
