"use client";

/**
 * One recurring problem: how often it was counted, its name, what is wrong,
 * where the fix stands when the tab does not already say it, and when it was
 * last seen. Opening the row shows the plans, the way to start a fix, and the
 * record's own text.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { Copy, ExternalLink, Play } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { RecordDetail, RecordRow, StatusBadge } from "@/components/console";
import { describePlanStatus } from "@/components/admin/coord/planStatus";
import { MarkdownView } from "@/components/overview/MarkdownView";
import { fetchCoordFindingById } from "@/lib/api/operations/coordFindings";
import { findingHref } from "../../findings/_lib/findingStatus";
import { sessionLabel, workFor, type LiveState } from "../../plans/planList";
import {
  DOSSIER_REMEDIATION_CLASS,
  DOSSIER_STATUS_PALETTE,
  countMark,
  countSentence,
  dayText,
  deriveDossierStatus,
  dossierName,
  fixPlan,
  isFinished,
  openPlan,
  readinessLabel,
  remediationsOf,
  seenAgo,
  type CoordDossierRow,
  type DossierTabId,
  type FixPlan,
} from "../_lib/dossierStatus";
import { READY, dossierHref } from "../_lib/dossierDeepLink";

/** The instruction that starts a fix for one problem. */
export function fixCommand(slug: string): string {
  return `/pvi dossier:${slug}`;
}

/** Who works on the fix, from the plans that are in progress. */
function workNote(plans: FixPlan[], live: LiveState | null): string | null {
  if (live === null || live.state === "pending") return null;
  const works = plans
    .filter((p) => p.live?.toLowerCase() === "in_progress")
    .map((p) => workFor(live, p.href === null ? "" : p.text));
  for (const w of works) {
    const label = sessionLabel(w);
    if (label !== null) return label;
  }
  if (works.length === 0) return null;
  return works.every((w) => w.kind === "no_session")
    ? "No session reported"
    : "Sessions not read";
}

export function DossierRow({
  dossier,
  tab,
  live,
  started,
  expanded,
  onToggle,
  onStart,
  onCopy,
  onShowAlone,
}: {
  dossier: CoordDossierRow;
  tab: DossierTabId;
  /** The sessions now working, or null where the page did not ask. */
  live: LiveState | null;
  /** A session for this problem was started from this page just now. */
  started: boolean;
  expanded: boolean;
  onToggle: () => void;
  onStart: (slug: string) => void;
  onCopy: (slug: string) => void;
  onShowAlone: (slug: string) => void;
}) {
  const status = deriveDossierStatus(dossier);
  const { name, sentence } = dossierName(dossier);
  const plans = remediationsOf(dossier).map(fixPlan);
  const note = started ? "Session requested" : workNote(plans, live);
  // On a tab of one state its badge would be the same word on every row.
  const sameWord = tab === "none" || tab === "fixing" || tab === "shipped";
  const ready = tab === "none" && dossier.readiness === READY;
  const lastSeen = dayText(dossier.last_seen);

  return (
    <RecordRow
      data-testid="coord-dossier-row"
      // On a phone the name has its own line and the explanation two below it:
      // the label sets its own limit.
      className="@max-[36rem]/record-row:[&>[data-console-row]>span:not([data-slot=badge])]:line-clamp-none"
      identity={
        <span
          className="tabular-nums"
          title={`${countSentence(dossier.recurrence_count)}, since it was first seen.`}
          data-testid={`coord-dossier-count-${dossier.finding_id}`}
        >
          {countMark(dossier.recurrence_count)}
        </span>
      }
      label={
        <span title={sentence ? `${name}: ${sentence}` : name}>
          <span className="font-medium @max-[36rem]/record-row:block">
            {name}
          </span>
          {sentence && (
            <span className="text-muted-foreground @max-[36rem]/record-row:line-clamp-2">
              {" "}
              {sentence}
            </span>
          )}
        </span>
      }
      status={
        <>
          {note !== null && (
            <Badge
              variant="outline"
              className={`max-w-[16rem] text-[11px] ${note === "No session reported" || note === "Sessions not read" ? "text-muted-foreground" : "text-foreground"}`}
              title={note}
              data-testid="coord-dossier-note"
            >
              <span className="truncate">{note}</span>
            </Badge>
          )}
          {ready && (
            <Badge
              variant="outline"
              className={`text-[11px] ${DOSSIER_REMEDIATION_CLASS.none}`}
              title="The sessions that met it say there is enough evidence to start a fix."
            >
              ready to fix
            </Badge>
          )}
          {!sameWord && (
            <StatusBadge status={status} palette={DOSSIER_STATUS_PALETTE} />
          )}
        </>
      }
      time={
        <span
          className="shrink-0 text-xs tabular-nums text-muted-foreground"
          title={lastSeen ? `Last seen ${lastSeen}` : "No last-seen date"}
          data-testid="row-time"
        >
          {seenAgo(dossier.last_seen)}
        </span>
      }
      attention={status.attention}
      expanded={expanded}
      onToggle={onToggle}
    >
      <DossierDetail
        dossier={dossier}
        name={name}
        sentence={sentence}
        plans={plans}
        statusReason={status.reason}
        fixUnknown={
          status.attention !== "none" &&
          !(
            plans.length > 0 && plans.every((p) => p.unplanned || isFinished(p))
          )
        }
        started={started}
        onStart={onStart}
        onCopy={onCopy}
        onShowAlone={onShowAlone}
      />
    </RecordRow>
  );
}

function Plans({ plans, id }: { plans: FixPlan[]; id: string }) {
  if (plans.length === 0) return null;
  return (
    <ul
      className="space-y-2 text-sm"
      data-testid={`coord-dossier-remediations-${id}`}
    >
      {plans.map((p, i) => (
        <li key={`${p.text}-${i}`} className="[overflow-wrap:anywhere]">
          {p.unplanned ? "To do, no plan yet: " : "Fix plan: "}
          {p.href ? (
            <Link className="underline underline-offset-2" href={p.href}>
              {p.text}
            </Link>
          ) : (
            p.text
          )}
          {!p.unplanned && (
            <>
              {" — "}
              <span
                className="font-medium"
                data-testid={`coord-dossier-live-${id}-${i}`}
              >
                {p.live === null
                  ? "state not known, coord holds no plan of this name"
                  : p.live === ""
                    ? "no status set"
                    : describePlanStatus(p.live).label}
              </span>
            </>
          )}
          {p.held && " (on hold)"}
          {p.note && (
            <span className="block text-xs text-muted-foreground">
              Note in the record, may be older: {p.note}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function DossierDetail({
  dossier,
  name,
  sentence,
  plans,
  statusReason,
  fixUnknown,
  started,
  onStart,
  onCopy,
  onShowAlone,
}: {
  dossier: CoordDossierRow;
  name: string;
  sentence: string | null;
  plans: FixPlan[];
  statusReason: string | undefined;
  fixUnknown: boolean;
  started: boolean;
  onStart: (slug: string) => void;
  onCopy: (slug: string) => void;
  onShowAlone: (slug: string) => void;
}) {
  const id = dossier.finding_id;
  const slug = (dossier.slug ?? "").trim();
  const first = dayText(dossier.first_seen);
  const last = dayText(dossier.last_seen);
  const open = openPlan(plans);

  return (
    <RecordDetail
      data-testid={`coord-dossier-detail-${id}`}
      why={
        <div className="space-y-1">
          <p className="[overflow-wrap:anywhere]">{sentence ?? name}</p>
          <p className="text-xs text-muted-foreground">
            {countSentence(dossier.recurrence_count)}. First seen{" "}
            {first ?? "on an unknown date"}, last seen{" "}
            {last ?? "on an unknown date"}. The sessions&apos; own word for it:{" "}
            {readinessLabel(dossier.readiness)}.
          </p>
        </div>
      }
      problems={
        <div className="space-y-2">
          <p data-testid={`coord-dossier-state-${id}`}>{statusReason}</p>
          <Plans plans={plans} id={id} />
        </div>
      }
      actions={
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {open?.href && (
              <Button asChild size="sm">
                <Link href={open.href} data-testid="coord-dossier-open-plan">
                  <ExternalLink className="size-3.5" aria-hidden />
                  Open the fix plan
                </Link>
              </Button>
            )}
            {slug && !open && (
              <Button
                type="button"
                size="sm"
                variant={fixUnknown || started ? "outline" : "default"}
                onClick={() => onStart(slug)}
                title="Opens the form that starts a session, with the instruction filled in. Nothing starts until you press Start there."
                data-testid="coord-dossier-start"
              >
                <Play className="size-3.5" aria-hidden />
                {fixUnknown || started
                  ? "Start a session anyway…"
                  : "Start a session…"}
              </Button>
            )}
            {slug && (
              <Button asChild size="sm" variant="outline">
                <Link
                  href={dossierHref(slug)}
                  title="Shows this problem alone. The address can be shared."
                  onClick={(e) => {
                    // A modified click (new tab, copy) keeps the real link.
                    if (
                      e.button !== 0 ||
                      e.metaKey ||
                      e.ctrlKey ||
                      e.shiftKey ||
                      e.altKey
                    )
                      return;
                    e.preventDefault();
                    onShowAlone(slug);
                  }}
                  data-testid={`coord-dossier-permalink-${id}`}
                >
                  Link to this problem
                </Link>
              </Button>
            )}
          </div>
          {slug && !open && (
            <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <span>For a session that already runs:</span>
              <code className="select-all text-foreground [overflow-wrap:anywhere]">
                {fixCommand(slug)}
              </code>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() => onCopy(slug)}
                data-testid="coord-dossier-copy"
              >
                <Copy className="size-3" aria-hidden />
                Copy
              </Button>
            </p>
          )}
        </div>
      }
      history={<DossierText id={id} name={name} />}
      raw={
        <p className="font-mono text-[10px] text-muted-foreground/60 [overflow-wrap:anywhere]">
          {slug && <span className="select-all">{slug}</span>}
          {slug && " · "}
          <Link
            className="underline"
            href={findingHref(id)}
            title="The same record on the Findings page"
            data-testid={`coord-dossier-open-${id}`}
          >
            {id}
          </Link>
        </p>
      }
    />
  );
}

type TextReading =
  | { state: "pending" }
  | { state: "failed" }
  | { state: "none" }
  | { state: "gone" }
  | { state: "loaded"; body: string };

/** The record's own text: read when the row opens, never with the list. */
function DossierText({ id, name }: { id: string; name: string }) {
  const [reading, setReading] = useState<TextReading>({ state: "pending" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setReading({ state: "pending" });
    void (async () => {
      try {
        const answer = (await fetchCoordFindingById(id)) as {
          unavailable?: unknown;
          findings?: { finding_id?: string; body?: string | null }[];
        } | null;
        if (!live) return;
        if (!answer || answer.unavailable || !Array.isArray(answer.findings)) {
          setReading({ state: "failed" });
          return;
        }
        const record = answer.findings.find((f) => f?.finding_id === id);
        if (!record) {
          setReading({ state: "gone" });
          return;
        }
        const body = (record.body ?? "").trim();
        setReading(body === "" ? { state: "none" } : { state: "loaded", body });
      } catch {
        if (live) setReading({ state: "failed" });
      }
    })();
    return () => {
      live = false;
    };
  }, [id, attempt]);

  if (reading.state === "loaded") {
    return (
      <div
        className="max-h-[60vh] overflow-y-auto rounded-md border border-border bg-background/40 px-4 py-3"
        tabIndex={0}
        role="region"
        aria-label={`Record of ${name}`}
        data-testid="coord-dossier-text"
      >
        <MarkdownView
          className="prose-sm break-words"
          headingOffset={2}
          liveBlocks={false}
        >
          {reading.body.replace(/^#+ *DOSSIER\b[^\n]*\n+/i, "")}
        </MarkdownView>
      </div>
    );
  }
  return (
    <p
      className="text-sm text-muted-foreground"
      data-testid="coord-dossier-text-note"
    >
      {reading.state === "pending" && "Loading the record…"}
      {reading.state === "none" && "The record has no text."}
      {reading.state === "gone" &&
        "This record was rewritten or removed since the list was read. Refresh the list."}
      {reading.state === "failed" && (
        <>
          The record&apos;s text could not be read.{" "}
          <Button
            type="button"
            size="sm"
            variant="link"
            className="h-auto p-0"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </Button>
        </>
      )}
    </p>
  );
}
