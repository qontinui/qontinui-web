"use client";

/**
 * What opening a plan row shows: who works on it, its pull requests, what to
 * do next, and the plan itself as text. One press to read.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink, History, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RecordDetail, relativeTime } from "@/components/console";
import { PlanDifficultyBadge } from "@/components/admin/coord/PlanDifficultyBadge";
import type { DifficultyCell } from "@/components/admin/coord/planDifficulty";
import { describePlanStatus } from "@/components/admin/coord/planStatus";
import type { SpawnModalProps } from "@/components/admin/coord/SpawnModal";
import { MarkdownView } from "@/components/overview/MarkdownView";
import { httpClient } from "@/services/service-factory";
import { ArtifactDetailPanel } from "../plan-library/_components/ArtifactDetailPanel";
import type {
  WorkArtifactDetail,
  WorkArtifactListResponse,
} from "../plan-library/types";
import type { ArtifactDocumentActions } from "./PlanRowDetail";
import { planText, type PlanListItem } from "./planList";
import { LIBRARY_API } from "./usePlanList";

type DocumentReading =
  | { state: "pending" }
  | { state: "failed" }
  | { state: "none" }
  | { state: "loaded"; detail: WorkArtifactDetail };

/** The document of this row: by id, or by the plan's name for a coord row. */
function usePlanDocument(item: PlanListItem): DocumentReading {
  const [reading, setReading] = useState<DocumentReading>({ state: "pending" });
  const { artifactId, slug } = item;
  useEffect(() => {
    let live = true;
    setReading({ state: "pending" });
    void (async () => {
      try {
        let id = artifactId;
        // A document is tied to its unit by `work_unit_slug`, which may differ
        // from the document's own name; only then by the name.
        for (const key of ["work_unit_slug", "slug"]) {
          if (id !== null) break;
          const qs = new URLSearchParams({
            kind: "plan",
            [key]: slug,
            limit: "1",
          });
          const found = await httpClient.get<WorkArtifactListResponse>(
            `${LIBRARY_API}?${qs}`
          );
          id = found.items[0]?.id ?? null;
        }
        if (id === null) {
          if (live) setReading({ state: "none" });
          return;
        }
        const detail = await httpClient.get<WorkArtifactDetail>(
          `/api/v1/plan-library/${encodeURIComponent(id)}`
        );
        if (live) setReading({ state: "loaded", detail });
      } catch {
        if (live) setReading({ state: "failed" });
      }
    })();
    return () => {
      live = false;
    };
  }, [artifactId, slug]);
  return reading;
}

function Sessions({ item }: { item: PlanListItem }) {
  const { work } = item;
  if (work.kind === "not_in_progress" || work.kind === "pending") return null;
  if (work.kind === "unknown") {
    return <p>Whether a session is working on it could not be read.</p>;
  }
  if (work.kind === "no_session") {
    return <p>In progress. No session has reported working on it.</p>;
  }
  return (
    <p data-testid="coord-plan-sessions">
      Worked on by{" "}
      {work.sessions.map((s, i) => (
        <span key={`${s.id ?? s.name}:${i}`}>
          {i > 0 && ", "}
          {s.id ? (
            <Link
              href={`/sessions/${encodeURIComponent(s.id)}`}
              className="font-medium underline underline-offset-2"
            >
              {s.name}
            </Link>
          ) : (
            <span className="font-medium">{s.name}</span>
          )}
          {s.lastSeen && ` (active ${relativeTime(s.lastSeen)})`}
        </span>
      ))}
    </p>
  );
}

function PullRequests({
  reading,
  ofUnit,
}: {
  reading: DocumentReading;
  /** The row is a coord unit, so "unlinked" is about its document only. */
  ofUnit: boolean;
}) {
  if (reading.state !== "loaded") return null;
  const { coord } = reading.detail;
  if (coord.linked_prs_state === "unavailable") {
    return <p>Its pull requests could not be read.</p>;
  }
  if (ofUnit && coord.linked_prs_state === "unlinked") {
    return <p>Its pull requests were not looked up: see the full page.</p>;
  }
  if (coord.linked_prs.length === 0) return null;
  return (
    <p data-testid="coord-plan-prs">
      Pull requests:{" "}
      {coord.linked_prs.map((pr, i) => {
        const repo = pr.repo ?? "";
        const text = `${repo.split("/").pop()} #${pr.pr_number}`;
        return (
          <span key={`${repo}#${pr.pr_number}`}>
            {i > 0 && ", "}
            {repo.includes("/") ? (
              <a
                href={`https://github.com/${repo}/pull/${pr.pr_number}`}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2"
              >
                {text}
              </a>
            ) : (
              text
            )}
            {pr.state && ` (${pr.state})`}
          </span>
        );
      })}
    </p>
  );
}

const DOCUMENT_NOTE = {
  pending: "Loading the plan…",
  failed: "The plan could not be loaded. Close and open the row to try again.",
  none: "No document was found for this plan.",
} as const;

export interface SpawnTarget {
  planSlug: string;
  workUnit: NonNullable<SpawnModalProps["workUnit"]>;
}

function spawnTarget(
  item: PlanListItem,
  reading: DocumentReading
): SpawnTarget {
  return {
    planSlug: item.slug,
    workUnit: {
      // coord's own statement about the document, where there is one. A lookup
      // that found nothing is not proof that none exists.
      ...(item.body ?? { has_body: "unknown" as const }),
      ...(reading.state === "loaded" ? { has_body: true } : {}),
      title: item.title,
      status: item.status ?? undefined,
    },
  };
}

export function PlanListDetail({
  item,
  difficulty,
  actions,
  onStart,
}: {
  item: PlanListItem;
  difficulty: DifficultyCell;
  actions: ArtifactDocumentActions;
  onStart: (target: SpawnTarget) => void;
}) {
  const reading = usePlanDocument(item);
  /** The artifact shown in the full record, or null while it is closed. */
  const [recordId, setRecordId] = useState<string | null>(null);

  // Any record that says so counts: coord may have it in progress while its
  // document says blocked.
  const blocked = [
    item.status,
    item.documentStatus,
    reading.state === "loaded" ? reading.detail.status : null,
  ].some((status) => status?.trim().toLowerCase() === "blocked");
  const artifactId = reading.state === "loaded" ? reading.detail.id : null;
  // A document may name no work unit, or one that is gone: no page to open. A
  // row from coord has its unit, whatever its document says.
  const unitState =
    reading.state === "loaded" ? reading.detail.coord.work_unit_state : null;
  const hasUnitPage =
    item.body !== null ||
    (unitState !== "unlinked" && unitState !== "dangling");
  const sessionId =
    item.work.kind === "working"
      ? (item.work.sessions.find((s) => s.id !== null)?.id ?? null)
      : null;

  return (
    <RecordDetail
      data-testid="coord-plan-detail"
      why={
        <div className="space-y-1 text-sm">
          <p className="font-medium @min-[45rem]/record-row:hidden">
            {item.title}
          </p>
          <Sessions item={item} />
          {blocked && (
            <p>
              The plan says it is blocked. Read why in its text before you start
              a session.
            </p>
          )}
          {item.documentStatus !== null && (
            <p>
              The document still says “
              {describePlanStatus(item.documentStatus).label}”.
            </p>
          )}
          <PullRequests reading={reading} ofUnit={item.body !== null} />
          {difficulty.kind === "rated" && (
            <p className="flex items-center gap-2">
              Difficulty <PlanDifficultyBadge cell={difficulty} />
            </p>
          )}
        </div>
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {sessionId !== null && (
            <Button asChild size="sm">
              <Link href={`/sessions/${encodeURIComponent(sessionId)}`}>
                Open session
              </Link>
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant={item.work.kind === "working" ? "outline" : "default"}
            // What the form says about the document must be settled first.
            disabled={reading.state === "pending"}
            onClick={() => onStart(spawnTarget(item, reading))}
            title="Opens a form with the computer and the instructions. Nothing starts until you confirm it there."
            data-testid="coord-plan-start-session"
          >
            <Play className="size-3.5" aria-hidden />
            {item.work.kind === "working"
              ? "Start another session…"
              : "Start a session…"}
          </Button>
          {hasUnitPage && (
            <Button asChild size="sm" variant="outline">
              <Link
                href={`/admin/coord/work-units/${encodeURIComponent(item.slug)}`}
              >
                <ExternalLink className="size-3.5" aria-hidden />
                Full page
              </Link>
            </Button>
          )}
          {artifactId !== null && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-expanded={recordId !== null}
              onClick={() =>
                setRecordId((open) => (open === null ? artifactId : null))
              }
              data-testid="coord-plan-record"
            >
              <History className="size-3.5" aria-hidden />
              Versions and links
            </Button>
          )}
        </div>
      }
      history={
        recordId !== null ? (
          <ArtifactDetailPanel
            artifactId={recordId}
            fetchDetail={actions.fetchDetail}
            correctKind={actions.correctKind}
            onOpenArtifact={setRecordId}
            onClose={() => setRecordId(null)}
            className="rounded-md border"
          />
        ) : reading.state === "loaded" ? (
          <div
            className="max-h-[60vh] overflow-y-auto rounded-md border border-border bg-background/40 px-4 py-3"
            tabIndex={0}
            role="region"
            aria-label={`Text of ${item.title}`}
            data-testid="coord-plan-text"
          >
            <MarkdownView
              className="prose-sm break-words"
              headingOffset={2}
              liveBlocks={false}
            >
              {planText(reading.detail.body, item.title)}
            </MarkdownView>
          </div>
        ) : (
          <p
            className="text-sm text-muted-foreground"
            data-testid="coord-plan-document-note"
          >
            {DOCUMENT_NOTE[reading.state]}
          </p>
        )
      }
      raw={item.slug}
    />
  );
}
