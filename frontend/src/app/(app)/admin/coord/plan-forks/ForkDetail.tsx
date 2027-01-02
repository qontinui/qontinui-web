"use client";

/** What opening a row shows: why it is listed, and the text of each copy. */

import { useEffect, useState } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import {
  NAVIGATION_ONLY_PROPS,
  RecordDetail,
  absoluteTime,
  relativeTime,
} from "@/components/console";
import { Button } from "@/components/ui/button";
import { httpClient } from "@/services/service-factory";
import { kindLabel, type WorkArtifactDetail } from "../plan-library/types";
import { PlanText } from "../plans/PlanText";
import { planTitle } from "../plans/planList";
import {
  COPY_ROLE_LABEL,
  copyRole,
  orderVariants,
  rowStatus,
  scannedCopy,
  statusWords,
  type DivergentVariant,
  type ForkRow,
} from "./forkStatus";

type Reading =
  | { state: "pending" }
  | { state: "failed" }
  | { state: "loaded"; body: string };

function useCopyText(id: string | null): Reading {
  const [reading, setReading] = useState<Reading>({ state: "pending" });
  useEffect(() => {
    if (id === null) return;
    let live = true;
    setReading({ state: "pending" });
    httpClient
      .get<WorkArtifactDetail>(`/api/v1/plan-library/${encodeURIComponent(id)}`)
      .then(
        (detail) => {
          if (live) setReading({ state: "loaded", body: detail.body });
        },
        () => {
          if (live) setReading({ state: "failed" });
        }
      );
    return () => {
      live = false;
    };
  }, [id]);
  return reading;
}

function CopyText({ copy }: { copy: DivergentVariant }) {
  const reading = useCopyText(copy.id);
  if (reading.state !== "loaded") {
    return (
      <p
        className="text-sm text-muted-foreground"
        data-testid="coord-fork-text-note"
      >
        {reading.state === "pending"
          ? "Loading the text…"
          : "The text could not be loaded. Close and open the row to try again."}
      </p>
    );
  }
  const title = planTitle(copy.title, "");
  return (
    <div
      className="max-h-[60vh] overflow-y-auto rounded-md border border-border bg-background/40 px-4 py-3"
      tabIndex={0}
      role="region"
      aria-label={`Text of ${title || "this copy"}`}
      data-testid="coord-fork-text"
    >
      <PlanText body={reading.body} title={title} />
    </div>
  );
}

export function ForkDetail({ row, now }: { row: ForkRow; now: number }) {
  const { slug, variants } = row.group;
  const copies = orderVariants(variants);
  const live = row.type === "copies" ? scannedCopy(variants) : null;
  const ordered = live
    ? [live, ...copies.filter((v) => v.id !== live.id)]
    : copies;
  const [chosen, setChosen] = useState<string | null>(null);
  const shown = ordered.find((v) => v.id === chosen) ?? ordered[0];
  const status = rowStatus(row, now);
  const isPlan = variants.some((v) => v.kind === "plan");

  /** What tells this copy from the next: its source, or its type. */
  const name = (v: DivergentVariant, i: number) =>
    row.type === "name"
      ? kindLabel(v.kind)
      : (COPY_ROLE_LABEL[copyRole(v, variants, now)] ?? `Copy ${i + 1}`);

  return (
    <RecordDetail
      data-testid="coord-fork-detail"
      why={
        <div className="space-y-1">
          <p data-testid="coord-fork-why">{status.reason}</p>
          {status.kind === "updates_stopped" && (
            <p>
              To start the updates again, press “Confirm this type” on the one
              the file is:{" "}
              {ordered.map((v, i) => (
                <span key={v.id}>
                  {i > 0 && " or "}
                  <Link
                    href={`/admin/coord/plan-library/artifacts?open=${encodeURIComponent(v.id)}&view=record`}
                    className="underline underline-offset-2"
                    data-testid="coord-fork-confirm-link"
                  >
                    {kindLabel(v.kind).toLowerCase()}
                  </Link>
                </span>
              ))}
              .
            </p>
          )}
        </div>
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {ordered.map((v, i) => (
            <Button
              key={v.id}
              {...NAVIGATION_ONLY_PROPS}
              type="button"
              size="sm"
              variant={v.id === shown?.id ? "secondary" : "outline"}
              aria-pressed={v.id === shown?.id}
              className="h-auto min-h-8 max-w-full border border-border flex-col items-start gap-0 whitespace-normal py-1.5 text-left"
              onClick={() => setChosen(v.id)}
              data-testid="coord-fork-copy"
            >
              <span>{name(v, i)}</span>
              <span
                className="text-xs font-normal text-muted-foreground"
                title={absoluteTime(v.updated_at)}
              >
                {statusWords(v.status)} · saved{" "}
                {relativeTime(v.updated_at, { absent: "at an unknown time" })}
              </span>
            </Button>
          ))}
          {isPlan && (
            <Button asChild size="sm" variant="ghost">
              <Link href={`/admin/coord/plans?q=${encodeURIComponent(slug)}`}>
                <ExternalLink className="size-3.5" aria-hidden />
                Find it in Plans
              </Link>
            </Button>
          )}
        </div>
      }
      history={
        shown ? (
          // A new digest is a new text: read it again.
          <CopyText key={`${shown.id}:${shown.content_sha256}`} copy={shown} />
        ) : (
          <p className="text-sm text-muted-foreground">
            The library did not list the copies.
          </p>
        )
      }
      raw={
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Technical details</summary>
          <p className="mt-2 font-mono [overflow-wrap:anywhere]">{slug}</p>
          <dl
            className="mt-2 space-y-2 font-mono [overflow-wrap:anywhere]"
            data-testid="coord-fork-technical"
          >
            {ordered.map((v, i) => (
              <div key={v.id}>
                <dt>{name(v, i)}</dt>
                <dd>folder: {v.source_repo ?? "not recorded"}</dd>
                <dd>file: {v.source_path ?? "not recorded"}</dd>
                <dd>
                  type: {v.kind}
                  {v.kind_locked ? " (fixed)" : ""} · stored by:{" "}
                  {v.captured_by ?? "not stated"} · version {v.current_version}
                </dd>
                <dd>text digest: {v.content_sha256 || "not stated"}</dd>
                <dd>id: {v.id}</dd>
              </div>
            ))}
          </dl>
        </details>
      }
    />
  );
}
