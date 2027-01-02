"use client";

/**
 * /admin/coord/overlord/flow — does the overlord actually move sessions?
 *
 * Plan `2026-10-23-the-overlord-keeps-no-record-of-session-flow-so-its-development-runs-on-anecdote`
 * Phase 4. Reads coord's `GET /coord/overlord/flow` through the web proxy —
 * ONE payload, derived by coord over the window's `/triage-sessions` passes:
 * time from a session first stopping to its close, what a nudge led to, which
 * sessions sat unchanged pass after pass, the UNKNOWN share of the latest
 * pass, and each pass's verdict histogram.
 *
 * ## Structure (the `/admin/coord/verification` shape)
 *
 * - **R1** — a `<HealthStrip>` DERIVED from that one payload
 *   (`deriveFlowHealth`); no second fetch.
 * - **Window picker** — the windows of the Activity page, in its words.
 * - **Metric tiles** — one `<StatCluster>` per metric under its heading, so
 *   the numbers compose the console's existing count vocabulary rather than
 *   minting a tile component (§6.4).
 * - **Stayed the same** — `<RecordList>` of `<UnchangedRow>`; each opens to
 *   the per-session console view when a Claude session id was proven.
 * - **What the rounds found** — the histogram over time, in a
 *   `<CollapsiblePanel>` with an `sr-only` table (R7).
 * - **Closed sessions** — the sessions behind the time-to-close tile.
 * - **By version of the overlord** — coord's `groups`, from the same one
 *   payload: do the numbers move when the overlord changes?
 * - **Rounds** — has its own read (coord's pass ledger, on opening the panel):
 *   each run, and on opening one, every tab it looked at. A failure there stays
 *   there; the strip never reads it.
 *
 * The lists that name sessions also read their titles, as the Activity page
 * does; without one a session goes by the start of its id.
 *
 * **Three states per number** (`overlordFlowStatus.ts`): measured; "not known"
 * with coord's reason; and "not known". A failed read before any answer is
 * UNKNOWN everywhere (`readIsUnknown`) — never a zero, never an empty list.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  HealthStrip,
  NAVIGATION_ONLY_PROPS,
  RecordList,
  RefreshButton,
  StatCluster,
  readIsUnknown,
  type Stat,
} from "@/components/console";
import {
  ACTIVITY_WINDOWS,
  type ActivityHours,
} from "@/lib/api/operations/overlordActivity";
import { fetchOverlordFlow } from "@/lib/api/operations/overlordFlow";
import type { ProjectPin } from "@/services/http-client";
import { PageWriteGuardProvider } from "../../prompt-documents/_components/PageWriteGuard";
import { WINDOW_WORDS } from "../_lib/stateLine";
import { NOT_KNOWN } from "../_lib/words";
import { useProject } from "../_shared/useProject";
import { ClosedSessionsPanel } from "./_components/ClosedSessionsPanel";
import { PassesPanel } from "./_components/PassesPanel";
import { UnchangedRow } from "./_components/UnchangedRow";
import { VersionComparisonPanel } from "./_components/VersionComparisonPanel";
import { VerdictHistogramChart } from "./_components/VerdictHistogramChart";
import { useSessionTitles } from "./_hooks/useSessionTitles";
import {
  UNCHANGED_MIN_PASSES,
  deriveFlowHealth,
  durationWords,
  emptyListWords,
  flowQuery,
  histogramPoints,
  messageGap,
  metricWords,
  percentWords,
  readFlowBody,
  unchangedRowKey,
  type FlowView,
} from "./_lib/overlordFlowStatus";
import { UNKNOWN_FORM, whyNotRead } from "./_lib/whyNotRead";

const WINDOW_IDS: Record<ActivityHours, string> = {
  24: "24h",
  168: "7d",
  720: "30d",
};

function MetricTile({
  title,
  explain,
  stats,
  reading,
  testId,
}: {
  title: string;
  explain: string;
  stats: Stat[];
  /** Nothing has answered yet, which is not the same as "not known". */
  reading: boolean;
  testId: string;
}) {
  return (
    <section className="space-y-1.5" data-testid={testId}>
      <h2 className="text-xs font-medium text-muted-foreground m-0">{title}</h2>
      <StatCluster
        stats={reading ? stats.map((s) => ({ ...s, value: null })) : stats}
      />
      <p className="text-[11px] text-muted-foreground m-0">{explain}</p>
    </section>
  );
}

function timeToCloseStats(v: FlowView | null): Stat[] {
  const t = v?.timeToClose;
  return [
    {
      key: "median",
      label: "half of them within",
      value: metricWords(t?.medianSecs, durationWords, "none closed"),
      "data-testid": "overlord-flow-ttc-median",
    },
    {
      key: "p90",
      label: "nine of ten within",
      value: metricWords(t?.p90Secs, durationWords, "none closed"),
      "data-testid": "overlord-flow-ttc-p90",
    },
    {
      key: "count",
      label: "closed",
      value: t?.count ?? NOT_KNOWN,
      "data-testid": "overlord-flow-ttc-count",
    },
    {
      key: "triage",
      label: "closed by a round",
      value: t?.byTriage ?? NOT_KNOWN,
      tone: "muted",
      "data-testid": "overlord-flow-ttc-triage",
    },
    {
      key: "absent",
      label: "gone in a later round",
      value: t?.byAbsent ?? NOT_KNOWN,
      tone: "muted",
      title:
        "No longer there in a later round over all open tabs, without a restart of the runner in between.",
      "data-testid": "overlord-flow-ttc-absent",
    },
    {
      key: "absentUnproven",
      label: "gone after a restart",
      value: t?.absentUnproven ?? NOT_KNOWN,
      tone: "muted",
      title:
        "No longer there after the runner had restarted, or where it is not known which runner it was. A restart ends every session, so these do not count as closed.",
      "data-testid": "overlord-flow-ttc-absent-unproven",
    },
  ];
}

/** "4 of 10"; not known when one of the two is. */
function outOf(part: number | undefined, all: number | undefined): string {
  return part === undefined || all === undefined
    ? NOT_KNOWN
    : `${part} of ${all}`;
}

function nudgeProgressStats(v: FlowView | null): Stat[] {
  const n = v?.nudge;
  return [
    {
      key: "rate",
      label: "went on",
      value: metricWords(
        n?.progressRate,
        percentWords,
        n ? messageGap(n, "progress") : null
      ),
      "data-testid": "overlord-flow-nudge-progress-rate",
    },
    {
      key: "progressed",
      label: "messages with work after them",
      value: outOf(n?.progressed, n?.nudged),
      "data-testid": "overlord-flow-nudge-counts",
    },
    {
      key: "unmeasured",
      label: "not known if it went on",
      value: n?.unmeasured ?? NOT_KNOWN,
      tone: "muted",
      title:
        "No later round measured whether these sessions worked, so they are not in the percentage.",
      "data-testid": "overlord-flow-nudge-unmeasured",
    },
    {
      key: "pending",
      label: "not looked at again yet",
      value: n?.pending ?? NOT_KNOWN,
      tone: "muted",
      title:
        "No round has seen these sessions since their message, so they are not in the percentage.",
      "data-testid": "overlord-flow-nudge-pending",
    },
  ];
}

function nudgeFinishStats(v: FlowView | null): Stat[] {
  const n = v?.nudge;
  // The fraction coord's `finish_rate` is. A coord that sends no
  // `finish_unproven` predates the split and divided by `nudged`.
  const ends =
    n?.nudged === undefined ? undefined : n.nudged - (n.finishUnproven ?? 0);
  return [
    {
      key: "rate",
      label: "finished",
      value: metricWords(
        n?.finishRate,
        percentWords,
        n ? messageGap(n, "finish") : null
      ),
      "data-testid": "overlord-flow-nudge-finish-rate",
    },
    {
      key: "finished",
      label: "messages with a finish after them",
      value: outOf(n?.finished, ends),
      title:
        n?.finishUnproven === undefined
          ? undefined
          : "Without the sessions that are gone after a restart.",
      "data-testid": "overlord-flow-nudge-finish-counts",
    },
    {
      key: "unproven",
      label: "gone after a restart",
      value: n?.finishUnproven ?? NOT_KNOWN,
      tone: "muted",
      title:
        "No longer there after the runner had restarted, or where it is not known which runner it was. Whether they finished is not known, so they are not in the percentage.",
      "data-testid": "overlord-flow-nudge-finish-unproven",
    },
  ];
}

function unknownShareStats(v: FlowView | null): Stat[] {
  const latest = v?.latestUnknown;
  const share = latest === null ? null : latest?.share;
  return [
    {
      key: "share",
      label: "could not be read",
      value: metricWords(
        share,
        percentWords,
        latest === null ? "no round in this time" : "the last round has no tabs"
      ),
      tone: typeof share === "number" && share > 0 ? "warning" : "default",
      "data-testid": "overlord-flow-unknown-share",
    },
    {
      key: "rows",
      label: "tabs",
      value: outOf(latest?.unknownRows, latest?.rows),
      "data-testid": "overlord-flow-unknown-rows",
    },
  ];
}

export default function CoordOverlordFlowPage() {
  return (
    <PageWriteGuardProvider label="Session flow">
      <FlowOfProject />
    </PageWriteGuardProvider>
  );
}

/** Starts anew with the project. */
function FlowOfProject() {
  const { pin } = useProject();
  return <SessionFlow key={pin?.tenant} pin={pin} />;
}

/** Every read is made in the project of the page, whatever another tab shows. */
function SessionFlow({ pin }: { pin: ProjectPin | undefined }) {
  const [hours, setHours] = useState<ActivityHours>(168);
  /** The last good answer for the current window. */
  const [view, setView] = useState<FlowView | null>(null);
  /** Why the newest read failed. */
  const [error, setError] = useState<string | null>(null);
  /** Only the newest read may land — a window change supersedes the rest. */
  const reqRef = useRef(0);
  /** Lets the page's refresh re-read the separately fetched pass list. */
  const [refreshNonce, setRefreshNonce] = useState(0);

  const fetchFlow = useCallback(async () => {
    const req = ++reqRef.current;
    try {
      const body = readFlowBody(await fetchOverlordFlow(flowQuery(hours), pin));
      if (reqRef.current !== req) return;
      if (body) setView(body);
      setError(body ? null : UNKNOWN_FORM);
    } catch (e) {
      if (reqRef.current === req) setError(whyNotRead(e));
    }
  }, [hours, pin]);

  useEffect(() => {
    // A new window owns nothing the old one read: its numbers are about a
    // different span, so they go — a failure of the new read is then UNKNOWN,
    // never the old numbers relabelled.
    setView(null);
    setError(null);
    void fetchFlow();
  }, [fetchFlow]);

  const refresh = useCallback(async () => {
    setRefreshNonce((n) => n + 1);
    await fetchFlow();
  }, [fetchFlow]);

  const now = Date.now();
  const windowWords = `the last ${WINDOW_WORDS[hours]}`;
  const failed = error !== null;
  const unknown = readIsUnknown(view !== null, failed);
  /** Nothing has answered yet: "not read" here would blame a read still running. */
  const reading = view === null && !failed;
  const capped = view?.truncated === true;
  const health = deriveFlowHealth({ view, error, hours, now });
  const points = useMemo(
    () => (view?.series ? histogramPoints(view.series) : null),
    [view]
  );
  const titleOf = useSessionTitles(
    useMemo(
      () => view?.unchanged?.map((r) => r.claude_session_id) ?? [],
      [view]
    )
  );
  const empty = emptyListWords(view, failed, hours);

  return (
    <div
      className="p-3 sm:p-6 space-y-4"
      data-testid="coord-overlord-flow-page"
    >
      <HealthStrip
        level={health.level}
        headline={health.headline}
        detail={health.detail}
        badges={health.badges}
        data-testid="coord-overlord-flow-health"
      />

      <div className="flex flex-wrap items-center gap-1.5">
        <div
          role="group"
          aria-label="How far back"
          className="flex items-center gap-0.5"
        >
          {ACTIVITY_WINDOWS.map((w) => (
            <Button
              {...NAVIGATION_ONLY_PROPS}
              key={w}
              size="sm"
              variant={hours === w ? "secondary" : "ghost"}
              className="px-2 text-xs"
              aria-pressed={hours === w}
              onClick={() => setHours(w)}
              data-testid={`overlord-flow-window-${WINDOW_IDS[w]}`}
            >
              {WINDOW_WORDS[w]}
            </Button>
          ))}
        </div>
        <RefreshButton
          onRefresh={refresh}
          label="Read the records again"
          title="Reads the rounds up to now. The page does not do this by itself."
          data-testid="overlord-flow-refresh"
        />
        {unknown && (
          <p
            className="text-xs text-muted-foreground m-0"
            data-testid="overlord-flow-unknown"
          >
            No number below is known. That does not mean zero.
          </p>
        )}
      </div>

      <div
        className="grid gap-4 sm:grid-cols-2"
        data-testid="overlord-flow-tiles"
      >
        <MetricTile
          title="From stopping to closing"
          explain="Time from the first round that found a session stopped until it was closed, or gone in a later round."
          stats={timeToCloseStats(view)}
          reading={reading}
          testId="overlord-flow-tile-ttc"
        />
        <MetricTile
          title="Went on after a message"
          explain="How often the next rounds saw that the session had worked again."
          stats={nudgeProgressStats(view)}
          reading={reading}
          testId="overlord-flow-tile-nudge-progress"
        />
        <MetricTile
          title="Finished after a message"
          explain="How often the next rounds found the session finished or closed."
          stats={nudgeFinishStats(view)}
          reading={reading}
          testId="overlord-flow-tile-nudge-finished"
        />
        <MetricTile
          title="Could not be read, last round"
          explain="Open tabs whose state the last round could not find out."
          stats={unknownShareStats(view)}
          reading={reading}
          testId="overlord-flow-tile-unknown"
        />
      </div>

      <section className="space-y-2" data-testid="overlord-flow-unchanged">
        <h2 className="text-sm font-semibold m-0">
          Stayed the same in the last{" "}
          {view?.unchangedMinPasses ?? UNCHANGED_MIN_PASSES} rounds
        </h2>
        {view?.unchangedTruncated === undefined &&
          view?.unchanged &&
          view.unchanged.length > 0 && (
            <p
              className="text-xs text-muted-foreground m-0"
              data-testid="overlord-flow-unchanged-cut-unknown"
            >
              It is not known whether this list is complete.
            </p>
          )}
        {view?.unchangedTruncated === true && view.unchanged && (
          <p
            className="text-xs text-muted-foreground m-0"
            data-testid="overlord-flow-unchanged-cut"
          >
            These {view.unchanged.length} have stayed the same longest. There
            are more, which are not listed here.
          </p>
        )}
        <RecordList
          items={view?.unchanged ?? []}
          itemKey={unchangedRowKey}
          loaded={!reading}
          skeletonRows={3}
          renderRow={(r, ctx) => (
            <UnchangedRow
              row={r}
              title={titleOf(r.claude_session_id)}
              now={now}
              expanded={ctx.expanded}
              onToggle={ctx.onToggle}
            />
          )}
          empty={
            <p
              className="text-sm text-muted-foreground italic m-0"
              data-testid={`overlord-flow-unchanged-${empty.id}`}
            >
              {empty.words}
            </p>
          }
        />
      </section>

      <VerdictHistogramChart
        points={points}
        windowWords={windowWords}
        now={now}
        truncated={view?.seriesTruncated}
        reading={reading}
        capped={capped}
      />

      <ClosedSessionsPanel
        closed={view?.closed ?? null}
        total={view?.timeToClose.count}
        windowWords={windowWords}
        now={now}
        reading={reading}
        capped={capped}
      />

      <VersionComparisonPanel
        groups={view?.groups ?? null}
        reading={reading}
        capped={capped}
        unchangedMinPasses={view?.unchangedMinPasses}
      />

      <PassesPanel hours={hours} refreshNonce={refreshNonce} />
    </div>
  );
}
