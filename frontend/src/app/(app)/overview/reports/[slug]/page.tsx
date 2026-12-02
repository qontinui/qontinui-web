"use client";

/**
 * One report: its title and summary, its written narrative with the live
 * blocks in it (the stepper among them), the stops it holds, and its version
 * history. An editor can edit the narrative in place, withdraw or restore a
 * stop, and restore an earlier version of the narrative; a reader sees none
 * of those controls.
 *
 * Four answers the page keeps apart: loading, "couldn't be read", "this
 * project has no such report", and the report itself.
 */

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import {
  ReportProvider,
  type ReportView as ReportViewData,
} from "@/components/overview/blocks/ReportContext";
import { LoadFailure } from "@/components/overview/LoadFailure";
import { useCanEdit } from "@/components/overview/editing/permissions";
import {
  fetchReportVersion,
  fetchReportVersions,
  revertReport,
} from "@/components/overview/editing/api";
import { useOverviewProject } from "../../_hooks/useOverviewProject";
import { useReportPage, useReportView } from "../../_hooks/useReportPage";
import {
  PageHistory,
  type HistorySource,
  type VersionView,
} from "../../_components/PageHistory";
import { ReportBody } from "../../_components/ReportBody";
import { ReportStops } from "../../_components/ReportStops";
import type { ReportRecord, ReportVersionList } from "../../_lib/reports";

const historySource: HistorySource<ReportRecord> = {
  list: (id) => fetchReportVersions<ReportVersionList>(id),
  one: (id, version) => fetchReportVersion<VersionView>(id, version),
  revert: (id, version, current) =>
    revertReport<ReportRecord>(id, version, current),
};

function BackToReports() {
  return (
    <Link
      href="/overview/reports"
      className="rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-ui-bridge-id="overview.reports.back"
    >
      All reports
    </Link>
  );
}

export default function ReportView() {
  const { slug } = useParams<{ slug: string }>();
  const { projectId, hold, tenantsError, viewerId } = useOverviewProject();
  const canEdit = useCanEdit("reports");
  const page = useReportPage(slug, { hold, reloadKey: projectId });
  // Bumped when a stop is withdrawn or restored, so the timeline reads again.
  const [stopsChanged, setStopsChanged] = useState(0);
  const reportId = page.state.state === "ready" ? page.state.report.id : null;
  const view = useReportView(reportId, {
    hold,
    refreshKey: `${projectId}:${stopsChanged}`,
  });

  if (tenantsError) {
    return (
      <LoadFailure
        what="the list of projects"
        message={tenantsError}
        uiBridgeId="overview.reports.tenants.error"
      />
    );
  }

  return (
    <article
      className="max-w-[48rem] space-y-8"
      data-ui-bridge-id="overview.report"
    >
      <BackToReports />
      {page.state.state === "loading" && (
        <p className="text-sm text-muted-foreground">Loading the report…</p>
      )}
      {page.state.state === "error" && (
        <LoadFailure
          what="this report"
          message={page.state.message}
          uiBridgeId="overview.report.error"
        />
      )}
      {page.state.state === "missing" && (
        <p
          className="text-[15px] text-muted-foreground"
          data-ui-bridge-id="overview.report.missing"
        >
          This project has no such report. It may have been removed, or the
          address may be mistyped.
        </p>
      )}
      {page.state.state === "ready" && (
        <ReportReady
          report={page.state.report}
          views={view ? [view] : []}
          canEdit={canEdit}
          projectId={projectId}
          viewerId={viewerId}
          hold={hold}
          page={page}
          onStopsChanged={() => setStopsChanged((n) => n + 1)}
        />
      )}
    </article>
  );
}

function ReportReady({
  report,
  views,
  canEdit,
  projectId,
  viewerId,
  hold,
  page,
  onStopsChanged,
}: {
  report: ReportRecord;
  views: readonly ReportViewData[];
  canEdit: boolean;
  projectId: string | null;
  viewerId: string | null;
  hold: boolean;
  page: ReturnType<typeof useReportPage>;
  onStopsChanged: () => void;
}) {
  return (
    <>
      <header className="space-y-1.5">
        <h2
          className="font-[family-name:var(--font-overview-serif)] text-3xl leading-tight text-foreground"
          data-ui-bridge-id="overview.report.title"
        >
          {report.title}
        </h2>
        {report.summary && (
          <p
            className="text-[15px] leading-relaxed text-muted-foreground"
            data-ui-bridge-id="overview.report.summary"
          >
            {report.summary}
          </p>
        )}
        <p
          className="text-xs text-muted-foreground"
          data-ui-bridge-id="overview.report.version"
        >
          Version {report.version}
        </p>
      </header>
      <ReportProvider views={views} bound={report.slug}>
        <ReportBody
          report={report}
          canEdit={canEdit}
          projectId={projectId}
          viewerId={viewerId}
          update={page.update}
          uiBridgeId="overview.reports.narrative"
        />
      </ReportProvider>
      <ReportStops
        reportId={report.id}
        hold={hold}
        projectId={projectId}
        onChanged={onStopsChanged}
        uiBridgeId="overview.reports.stops"
      />
      <PageHistory
        page={report}
        canEdit={canEdit}
        onRestored={page.replace}
        source={historySource}
        noun="report"
        uiBridgeId="overview.reports.history"
      />
    </>
  );
}
