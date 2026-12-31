"use client";

/**
 * Reports: progress reports for stakeholders, each a written narrative over a
 * timeline of dated stops (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview`). The
 * list says, per report, what it is, when its latest stop was taken and by
 * what method, and how many stops it has.
 *
 * Three states the page never merges: loading, "couldn't be read" and "no
 * reports". A stop count it could not read is "not counted", never zero.
 */

import Link from "next/link";
import { Served, servedText } from "@/components/overview/blocks/served";
import { LoadFailure } from "@/components/overview/LoadFailure";
import {
  useResourceList,
  type ListState,
} from "@/components/overview/editing/useResource";
import { useOverviewBasePath } from "@/components/overview/view-context";
import { formatRelativeTime } from "@/lib/time-utils";
import { useOverviewProject } from "../_hooks/useOverviewProject";
import { NOT_SHARED } from "../_hooks/useReportPage";
import {
  REPORT_LIST_LIMIT,
  reportHref,
  STOP_LIST_LIMIT,
  summariseStops,
  type ReportRecord,
  type SnapshotRecord,
} from "../_lib/reports";
import { stopDate } from "../_lib/timeline";

function StopsLine({
  report,
  stops,
  uiBridgeId,
}: {
  report: ReportRecord;
  stops: ListState<SnapshotRecord>;
  uiBridgeId: string;
}) {
  let text: string;
  if (stops.state === "loading") text = "Loading its stops…";
  else if (stops.state === "error")
    text = "Stops not available: they couldn't be read.";
  else if (stops.withheld)
    text = "Stops not available: some are not shared with you.";
  else if (stops.degraded) text = `Stops not available: ${stops.degraded}`;
  else if (stops.items.length >= STOP_LIST_LIMIT)
    text = "Stops not counted: there are too many to count here.";
  else {
    const summary = summariseStops(stops.items).get(report.id);
    if (!summary || !summary.latest) text = "No stops yet.";
    else
      text = `Latest stop ${stopDate(summary.latest.as_of)} · ${servedText(summary.latest.method_label)} · ${summary.count} ${summary.count === 1 ? "stop" : "stops"}`;
  }
  return (
    <p
      className="mt-0.5 text-sm text-foreground"
      data-ui-bridge-id={uiBridgeId}
    >
      {text}
    </p>
  );
}

export default function ReportsPage() {
  const basePath = useOverviewBasePath();
  const { projectId, hold, tenantsError, unresolved } = useOverviewProject();
  const reports = useResourceList<ReportRecord>("reports", {
    hold,
    reloadKey: projectId,
  });
  // Every stop of every report, in one read; a report's line picks its own.
  // Withdrawn stops are history, not part of what a reader sees.
  const stops = useResourceList<SnapshotRecord>("report-snapshots", {
    params: { withdrawn: "false" },
    hold,
    reloadKey: projectId,
  });

  if (tenantsError) {
    return (
      <LoadFailure
        what={unresolved}
        message={tenantsError}
        uiBridgeId="overview.reports.tenants.error"
      />
    );
  }

  const list = reports.list;
  const notShared = list.state === "error" && list.code === NOT_SHARED;
  return (
    <div
      className="max-w-[48rem] space-y-6"
      data-ui-bridge-id="overview.reports"
    >
      <p className="text-sm leading-relaxed text-muted-foreground">
        Progress reports, each with a timeline of how things changed from one
        stop to the next. Looking for a brief, a plan or a contract? Those are
        under{" "}
        <Link
          href={`${basePath}/documents`}
          className="text-primary underline-offset-4 hover:underline"
        >
          Documents
        </Link>
        .
      </p>
      {list.state === "loading" && (
        <p className="text-sm text-muted-foreground">Loading reports…</p>
      )}
      {notShared && (
        <p
          className="text-[15px] text-muted-foreground"
          data-ui-bridge-id="overview.reports.not-shared"
        >
          This project&rsquo;s reports are not shared with you. Ask a project
          administrator if you should be able to read them.
        </p>
      )}
      {list.state === "error" && !notShared && (
        <LoadFailure
          what="the reports"
          message={list.message}
          httpStatus={list.status}
          uiBridgeId="overview.reports.error"
        />
      )}
      {list.state === "ready" && list.degraded && (
        <LoadFailure
          what="the reports"
          message={list.degraded}
          uiBridgeId="overview.reports.degraded"
        />
      )}
      {list.state === "ready" && !list.degraded && list.items.length === 0 && (
        <p
          className="text-[15px] text-muted-foreground"
          data-ui-bridge-id="overview.reports.empty"
        >
          {list.withheld
            ? "Reports exist in this project, but none is shared with you."
            : "No report has been published in this project yet."}
        </p>
      )}
      {list.state === "ready" && !list.degraded && list.items.length > 0 && (
        <ul
          className="divide-y divide-border rounded-md border border-border"
          data-ui-bridge-id="overview.reports.list"
        >
          {list.items.map((report) => (
            <li key={report.id} className="px-4 py-3">
              <Link
                href={reportHref(report, basePath)}
                className="rounded-sm text-[15px] font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-ui-bridge-id={`overview.reports.open-${report.slug}`}
              >
                <Served text={report.title} />
              </Link>
              {report.summary && (
                <p className="mt-1 text-sm text-muted-foreground">
                  <Served text={report.summary} />
                </p>
              )}
              <StopsLine
                report={report}
                stops={stops.list}
                uiBridgeId={`overview.reports.stops-${report.slug}`}
              />
              <p className="mt-0.5 text-xs text-muted-foreground">
                Edited {formatRelativeTime(report.updated_at)}
              </p>
            </li>
          ))}
        </ul>
      )}
      {list.state === "ready" && list.items.length >= REPORT_LIST_LIMIT && (
        <p
          className="text-sm text-muted-foreground"
          role="status"
          data-ui-bridge-id="overview.reports.cut-off"
        >
          This list stops at {REPORT_LIST_LIMIT} reports, in order of title. Any
          later ones are not shown.
        </p>
      )}
    </div>
  );
}
