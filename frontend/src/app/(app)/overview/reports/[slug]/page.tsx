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
import { useMemo, useState } from "react";
import {
  ReportProvider,
  type ReportView as ReportViewData,
} from "@/components/overview/blocks/ReportContext";
import { Served } from "@/components/overview/blocks/served";
import { LoadFailure } from "@/components/overview/LoadFailure";
import { useOverviewHref } from "@/components/overview/view-context";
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
import {
  withheldNarrative,
  type ReportRecord,
  type ReportVersionList,
} from "../../_lib/reports";

const historySource: HistorySource<ReportRecord> = {
  list: (id, options) => fetchReportVersions<ReportVersionList>(id, options),
  one: (id, version, options) =>
    fetchReportVersion<VersionView>(id, version, options),
  revert: (id, version, current, options) =>
    revertReport<ReportRecord>(id, version, current, options),
};

function BackToReports() {
  const href = useOverviewHref("/reports");
  return (
    <Link
      href={href}
      className="rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-ui-bridge-id="overview.reports.back"
    >
      All reports
    </Link>
  );
}

export default function ReportView() {
  const { slug } = useParams<{ slug: string }>();
  const { projectId, hold, tenantsError, unresolved, viewerId } =
    useOverviewProject();
  const canEdit = useCanEdit("reports");
  const page = useReportPage(slug, { hold, reloadKey: projectId });
  // Bumped when a stop is withdrawn or restored, so the timeline reads again.
  const [stopsChanged, setStopsChanged] = useState(0);
  const reportId = page.state.state === "ready" ? page.state.report.id : null;
  // A save or a restore moves the version: the blocks read the new one.
  const version =
    page.state.state === "ready" ? page.state.report.version : null;
  const view = useReportView(reportId, {
    hold,
    refreshKey: `${projectId}:${version}:${stopsChanged}`,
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
          httpStatus={page.state.status}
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
      {page.state.state === "none-shared" && (
        <p
          className="text-[15px] text-muted-foreground"
          data-ui-bridge-id="overview.report.none-shared"
        >
          This project&rsquo;s reports are not shared with you. Ask a project
          administrator if you should be able to read them.
        </p>
      )}
      {page.state.state === "not-shared" && (
        <p
          className="text-[15px] text-muted-foreground"
          data-ui-bridge-id="overview.report.not-shared"
        >
          No report at this address is shared with you. Ask a project
          administrator if you should be able to read one here.
        </p>
      )}
      {page.state.state === "ready" && (
        <ReportReady
          report={page.state.report}
          view={view}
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
  view,
  canEdit,
  projectId,
  viewerId,
  hold,
  page,
  onStopsChanged,
}: {
  report: ReportRecord;
  view: ReturnType<typeof useReportView>;
  canEdit: boolean;
  projectId: string | null;
  viewerId: string | null;
  hold: boolean;
  page: ReturnType<typeof useReportPage>;
  onStopsChanged: () => void;
}) {
  // The page owns this report's view: the blocks never load it themselves,
  // and a failed re-read shows as "can't be read", never as an older copy.
  const views = useMemo<readonly ReportViewData[]>(
    () => (view.state.state === "ready" ? [view.state.view] : []),
    [view.state]
  );
  const owned = useMemo(
    () =>
      view.state.state === "ready"
        ? undefined
        : {
            slug: report.slug,
            load: view.state,
            retry: view.retry,
          },
    [view.state, view.retry, report.slug]
  );
  const withheldWords = withheldNarrative(report).map((w) => w.words);
  return (
    <>
      <header className="space-y-1.5">
        <h2
          className="font-[family-name:var(--font-overview-serif)] text-3xl leading-tight text-foreground"
          data-ui-bridge-id="overview.report.title"
        >
          <Served text={report.title} />
        </h2>
        {report.summary && (
          <p
            className="text-[15px] leading-relaxed text-muted-foreground"
            data-ui-bridge-id="overview.report.summary"
          >
            <Served text={report.summary} />
          </p>
        )}
        {withheldWords.length > 0 && (
          <p
            role="status"
            className="text-sm text-muted-foreground"
            data-ui-bridge-id="overview.report.withheld"
          >
            Part of this report is withheld from you ({withheldWords.join(", ")}
            ), so what you read here is a placeholder.
          </p>
        )}
        <p
          className="text-xs text-muted-foreground"
          data-ui-bridge-id="overview.report.version"
        >
          Version {report.version}
        </p>
      </header>
      <ReportProvider views={views} bound={report.slug} owned={owned}>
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
