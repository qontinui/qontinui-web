"use client";

/**
 * The newest of each regular report, on top of the library: what it says in
 * one line, which day it is about, whether it is late, and the text one press
 * away. `regularReports.ts` says which reports and why they are read by name.
 */

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { RecordList, RecordRow, RowTime } from "@/components/console";
import { useArtifactDocument } from "../../plans/useArtifactDocument";
import {
  useEarlierReports,
  type useLatestReports,
  type LatestReading,
} from "../_hooks/useLatestReports";
import type { WorkArtifactSummary } from "../types";
import { ArtifactDetailPanel } from "./ArtifactDetailPanel";
import {
  REGULAR_REPORTS,
  isLate,
  reportDay,
  type RegularReport,
} from "./regularReports";

const EARLIER_SHOWN = 7;
const SEEN_KEY = "artifact-library:read-report:";

/** What this browser last opened. Storage may be off: then nothing is "New". */
function wasRead(slug: string, sha: string): boolean {
  try {
    return localStorage.getItem(SEEN_KEY + slug) === sha;
  } catch {
    return true;
  }
}

function markRead(slug: string, sha: string) {
  try {
    localStorage.setItem(SEEN_KEY + slug, sha);
  } catch {
    // Nothing to remember it in.
  }
}

type DocumentActions = ReturnType<typeof useArtifactDocument>;

function OpenDocument({
  artifactId,
  actions,
  onClose,
}: {
  artifactId: string;
  actions: DocumentActions;
  onClose: () => void;
}) {
  /** A linked document followed from this one's record. */
  const [followed, setFollowed] = useState<string | null>(null);
  return (
    <ArtifactDetailPanel
      artifactId={followed ?? artifactId}
      fetchDetail={actions.fetchDetail}
      correctKind={actions.correctKind}
      onOpenArtifact={setFollowed}
      onClose={onClose}
      textFirst
      inRow={followed === null || followed === artifactId}
    />
  );
}

function LatestRow({
  report,
  reading,
  expanded,
  onToggle,
  onRetry,
  actions,
}: {
  report: RegularReport;
  reading: LatestReading;
  expanded: boolean;
  onToggle: () => void;
  onRetry: () => void;
  actions: DocumentActions;
}) {
  if (reading.state === "pending") return <Skeleton className="h-14 w-full" />;
  if (reading.state !== "found") {
    return (
      <div
        className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border px-3 py-2 text-sm"
        data-testid={`latest-report-${reading.state}`}
      >
        <span className="font-medium">{report.name}</span>
        {reading.state === "none" ? (
          <span className="text-muted-foreground">
            None found in the library. It is written {report.rhythm}.
          </span>
        ) : (
          <>
            <span className="text-destructive">It could not be read.</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRetry}
              aria-label={`Try again: ${report.name}`}
            >
              Try again
            </Button>
          </>
        )}
      </div>
    );
  }

  const { artifact, body } = reading;
  const day = body ? reportDay(body) : null;
  const late = isLate(report, artifact.updated_at, Date.now());
  const isNew = !expanded && !wasRead(report.slug, artifact.content_sha256);
  const summary =
    body === null
      ? "Reading its summary…"
      : body === undefined
        ? "Its summary could not be read."
        : (report.headline(body) ?? report.noHeadline);
  const row = (
    <RecordRow
      data-testid={`latest-report-${report.slug}`}
      rowKey={artifact.id}
      label={
        <>
          <span className="font-medium">{report.name}</span>{" "}
          <span className="text-muted-foreground">
            {report.answers}
            {day && ` For ${day}.`}
          </span>
          {/* Open, the text itself says it. */}
          {!expanded && (
            <span
              className="block whitespace-normal break-words text-foreground"
              data-testid="latest-report-summary"
            >
              {summary}
            </span>
          )}
        </>
      }
      // The summary is what the row is for: never cut on a phone.
      className="@max-[36rem]/record-row:[&>[data-console-row]>span]:line-clamp-none"
      status={
        late || isNew ? (
          <span className="flex shrink-0 items-center gap-1.5">
            {isNew && <Badge variant="secondary">New</Badge>}
            {late && (
              <Badge
                variant="warning"
                title={`It is written ${report.rhythm}. No newer one has arrived.`}
              >
                Late: due {report.rhythm}
              </Badge>
            )}
          </span>
        ) : undefined
      }
      time={
        typeof body === "string" && (
          <RowTime at={artifact.updated_at} verb="Written" prefix="written " />
        )
      }
      expanded={expanded}
      onToggle={() => {
        if (!expanded) markRead(report.slug, artifact.content_sha256);
        onToggle();
      }}
    >
      <OpenDocument
        artifactId={artifact.id}
        actions={actions}
        onClose={onToggle}
      />
    </RecordRow>
  );
  if (body !== undefined) return row;
  return (
    <div className="space-y-1">
      {row}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onRetry}
        aria-label={`Read the summary again: ${report.name}`}
      >
        Try again
      </Button>
    </div>
  );
}

function EarlierReports({
  report,
  latest,
  actions,
}: {
  report: RegularReport;
  latest: WorkArtifactSummary;
  actions: DocumentActions;
}) {
  const { reading, retry } = useEarlierReports(report, latest);
  const [all, setAll] = useState(false);
  if (reading.state === "failed") {
    return (
      <p className="flex flex-wrap items-center gap-3 text-sm text-destructive">
        The earlier ones could not be read.
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void retry()}
        >
          Try again
        </Button>
      </p>
    );
  }
  const items = reading.state === "loaded" ? reading.items : [];
  const hidden = all ? 0 : Math.max(0, items.length - EARLIER_SHOWN);
  return (
    <div className="space-y-2" data-testid="earlier-reports">
      <RecordList
        items={all ? items : items.slice(0, EARLIER_SHOWN)}
        itemKey={(item) => item.id}
        loaded={reading.state === "loaded"}
        skeletonRows={3}
        empty={
          <p className="text-sm text-muted-foreground">
            No earlier ones found.
          </p>
        }
        renderRow={(item, ctx) => (
          <RecordRow
            label={
              <span title={item.title || item.slug}>{datedTitle(item)}</span>
            }
            time={
              <RowTime at={item.updated_at} verb="Written" prefix="written " />
            }
            expanded={ctx.expanded}
            onToggle={ctx.onToggle}
          >
            <OpenDocument
              artifactId={item.id}
              actions={actions}
              onClose={ctx.onToggle}
            />
          </RecordRow>
        )}
      />
      {hidden > 0 && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setAll(true)}
        >
          Show {hidden} more
        </Button>
      )}
      {hidden === 0 && reading.state === "loaded" && reading.truncated && (
        <p className="text-xs text-muted-foreground">
          Older ones may exist: search the library.
        </p>
      )}
    </div>
  );
}

/** The day a dated copy is for ends its name; most titles say it too. */
function datedTitle({ title, slug }: WorkArtifactSummary): string {
  const day = slug.slice(-10);
  return !title ? slug : title.includes(day) ? title : `${title} (${day})`;
}

export function LatestReports({
  reports: { readings, read, readAll },
}: {
  reports: ReturnType<typeof useLatestReports>;
}) {
  const actions = useArtifactDocument(readAll);
  const [open, setOpen] = useState<string | null>(null);
  const [earlier, setEarlier] = useState<string | null>(null);

  // A tenant whose fleet writes neither has nothing to see here.
  if (readings.every((r) => r.state === "none")) return null;

  const earlierIndex = REGULAR_REPORTS.findIndex((r) => r.slug === earlier);
  const earlierReport = REGULAR_REPORTS[earlierIndex];
  const earlierLatest = readings[earlierIndex];
  return (
    <section className="space-y-2" data-testid="latest-reports">
      <h3 className="text-sm font-semibold">Your regular reports</h3>
      <div className="space-y-1.5">
        {REGULAR_REPORTS.map((report, i) => (
          <LatestRow
            key={report.slug}
            report={report}
            reading={readings[i] ?? { state: "pending" }}
            expanded={open === report.slug}
            onToggle={() => setOpen(open === report.slug ? null : report.slug)}
            onRetry={() => void read(i)}
            actions={actions}
          />
        ))}
      </div>
      {readings.some((r) => r.state === "found") && (
        <div className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
          Earlier ones:
          {REGULAR_REPORTS.map(
            (report, i) =>
              readings[i]?.state === "found" && (
                <Button
                  key={report.slug}
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto px-1 py-1 text-xs"
                  aria-expanded={earlier === report.slug}
                  onClick={() =>
                    setEarlier(earlier === report.slug ? null : report.slug)
                  }
                >
                  {report.name}
                </Button>
              )
          )}
        </div>
      )}
      {earlierReport && earlierLatest?.state === "found" && (
        <EarlierReports
          key={earlierReport.slug}
          report={earlierReport}
          latest={earlierLatest.artifact}
          actions={actions}
        />
      )}
    </section>
  );
}
