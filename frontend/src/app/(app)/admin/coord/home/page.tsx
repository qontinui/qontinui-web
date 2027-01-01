"use client";

/**
 * /admin/coord/home — the operator's one screen.
 *
 * Plan
 * `2026-09-20-what-is-the-state-of-my-projects-and-what-needs-me-is-answerable-from-one-screen`
 * Phase 4. `audience_profile/human-operator` names *one-screen answerability*
 * — whether "what is the state of my projects, and what needs me" is
 * answerable from a single view without asking an agent — and this is that
 * view. `/admin/coord` redirects here.
 *
 * It renders coord's project state, `GET /api/v1/operations/project-state` (a
 * plain proxy of coord's `GET /coord/project-state`, the same shared core the
 * `coord_project_state` MCP tool serves), polled every 60 s — and, beside it,
 * coord's machine roster and (until coord serves `needs_me`) the Gates and
 * Questions pages' queue reads (`_hooks/useHomeSupplements.ts`), on the same
 * cadence, each labelled with its own source. There is no
 * websocket, no toast and no notification of any kind: the profile asks for
 * "the right altitude, not the fastest feed". A failed poll keeps the last
 * good render and stamps it with its age.
 *
 * Every derivation is in `components/admin/coord/coordHomeStatus.ts`; the
 * regions are composed from console primitives in `_components/HomeSections`.
 * The answerability test this page is measured by is
 * `answerability.questions.json` beside this file.
 *
 * ## Presentation mode (plan `2026-10-23-console-presentation-spaces` Phase 2)
 *
 * The coordination overview is lens surface 2 (`lensSurfaces.ts`), and it is
 * registered presentation-ready (`presentationReadiness.ts`) on the strength
 * of `page.presentation.test.tsx`. The same route and the same read, rendered
 * for an external evaluator (D1): the page opens with its caption and ONE
 * provenance line (the project-state read, dated by coord's answer), each
 * region with its title and one sentence, and a chip of its own only for a
 * figure read from somewhere else (machine health, the queue counts), a kept reading after a failed refresh is named as
 * the last one and never as current, free text is redacted, machines are
 * aliased, raw ids and coord's quoted errors are not rendered — a failed read
 * is explained in the page's own fixed words where its reason allows, and
 * withheld otherwise — and answering a decision is the operator's alone.
 * Nothing new is fetched. Style guide §3.14 records it; in operator mode the
 * page is unchanged.
 *
 * ## Subprojects (plan `2026-11-08-subprojects-group-sessions-gates-and-plans-and-say-why-one-stalled` F3)
 *
 * One operator-only line under the strip: how many subprojects have nothing
 * moving them, linking to the list (`_components/StalledSubprojectsLine`). It
 * reads coord's count itself, on this page's cadence, and mounts inside
 * `OperatorOnly`, so presentation mode neither shows it nor reads it.
 */

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useTenant } from "@/contexts/tenant-context";
import {
  Caption,
  OperatorOnly,
  usePresentationMode,
} from "@/components/presentation";
import {
  NOTHING_READ,
  deriveHomeStrip,
  needsKindSplit,
  type HomeQueue,
  type HomeStripQueues,
} from "@/components/admin/coord/coordHomeStatus";
import { unstatedRosterCut } from "@/components/admin/coord/machineHealth";
import { useProjectState } from "./_hooks/useProjectState";
import { useHomeSupplements } from "./_hooks/useHomeSupplements";
import { useWaitingQuestions } from "./_hooks/useWaitingQuestions";
import {
  operatorBadges,
  operatorHeadline,
  stripShortLine,
} from "./_lib/homeTriage";
import {
  correctLeftOut,
  presentedHomeFailure,
  type OtherReading,
} from "./_lib/homeLens";
import {
  GATES_SOURCE,
  MACHINES_SOURCE,
  QUESTIONS_SOURCE,
  supplementSource,
} from "./_lib/homeSupplements";
import { KeptReadingNotice, PageProvenance } from "./_components/HomeLens";
import { StalledSubprojectsLine } from "./_components/StalledSubprojectsLine";
import {
  CorrectSection,
  DegradingSection,
  DoesNotKnowSection,
  HomeStripSection,
  NeedsYouSection,
  OnTrackSection,
} from "./_components/HomeSections";

export default function CoordHomePage() {
  const { view, hasRead, stale, lastError, presentableError, refresh } =
    useProjectState();
  const { tenants } = useTenant();
  const { presenting } = usePresentationMode();
  const [correctOpen, setCorrectOpen] = useState(false);
  const shown = view ?? NOTHING_READ;
  // Beside the one project-state read: coord's machine roster (the source the
  // nav's Dev Ops badge counts), and — until coord serves `needs_me` — the
  // queue counts the Gates and Questions pages read (`_lib/homeSupplements`).
  const supplements = useHomeSupplements({
    needsQueues: shown.needsMe.state !== "read",
  });
  const { machines } = supplements;
  // Coord lists its oldest decisions only; while it leaves some out, the agent
  // questions are read beside it (`useWaitingQuestions`). Operator mode only.
  const leavesOut =
    shown.needsMe.state === "read" && shown.needsMe.omitted !== 0;
  const coordQuestions = needsKindSplit(shown.needsMe)?.questions ?? null;
  const waiting = useWaitingQuestions(
    !presenting && (leavesOut || (coordQuestions ?? 0) > 0),
    coordQuestions
  );
  const stripMachines = useMemo(
    () =>
      machines.state === "read" && machines.counts !== null
        ? {
            stale: machines.stale,
            counts: machines.counts,
            exclusions: machines.exclusions ?? { kind: "not_stated" as const },
            // Unstated is never "whole". Unreachable defensive fallback: a
            // read view always carries its cut.
            cut:
              machines.cut ??
              unstatedRosterCut(
                machines.counts.total + machines.counts.placeholders
              ),
          }
        : null,
    [
      machines.state,
      machines.counts,
      machines.stale,
      machines.exclusions,
      machines.cut,
    ]
  );
  // With coord's needs block unread, the strip's needs-you figure is the
  // queue counts' — exact when both were read, a lower bound naming the
  // unread one when only one was, and none when neither was.
  const { gates, questions } = supplements;
  const stripQueues = useMemo((): HomeStripQueues | null => {
    if (shown.needsMe.state === "read") return null;
    const g = gates.state === "read" ? gates.count : null;
    const q = questions.state === "read" ? questions.count : null;
    if (g === null && q === null) return null;
    const notRead: HomeQueue[] = [];
    if (g === null) notRead.push("gates");
    if (q === null) notRead.push("questions");
    return {
      count: (g ?? 0) + (q ?? 0),
      exact: notRead.length === 0 && gates.exact && questions.exact,
      stale: (g !== null && gates.stale) || (q !== null && questions.stale),
      notRead,
    };
  }, [shown.needsMe.state, gates, questions]);
  // While presenting, Correct? is left out when nothing is built behind it;
  // the strip then names no section the page does not show.
  const correctnessLeftOut =
    view !== null && correctLeftOut(view.correctness, presenting);
  const strip = useMemo(
    () =>
      deriveHomeStrip(view, {
        stale,
        machines: stripMachines,
        correctnessLeftOut,
        presenting,
        queues: stripQueues,
      }),
    [view, stale, stripMachines, correctnessLeftOut, presenting, stripQueues]
  );
  const shortLine = presenting ? null : stripShortLine(view, strip);
  const refreshSupplements = supplements.refresh;
  const refreshWaiting = waiting.refresh;
  // The one refresh re-reads everything the page shows.
  const refreshAll = useCallback(
    () =>
      Promise.all([refresh(), refreshSupplements(), refreshWaiting()]).then(
        () => undefined
      ),
    [refresh, refreshSupplements, refreshWaiting]
  );
  const tenantName =
    (view?.tenantId && tenants.find((t) => t.id === view.tenantId)?.name) ||
    null;
  // Every region renders the one answer on screen: coord's `generated_at`
  // dates it, and a kept one says so.
  const generatedAt = shown.generatedAt;
  const reading = { generatedAt, kept: stale };
  // The latest failure as this mode may show it: the operator's own words;
  // while presenting, the page's fixed words for it, or withheld when only
  // outside words can tell it. One decision, for every line that says it.
  const failure = presentedHomeFailure(lastError, presentableError, presenting);
  // The figures read beside the project state that the page shows: the
  // machine roster always; the queue counts while coord serves no needs_me.
  const queuesShown = shown.needsMe.state !== "read";
  const others: OtherReading[] = [
    { name: "machine health", reading: machines },
    ...(queuesShown
      ? [
          { name: "the open-gate count", reading: supplements.gates },
          {
            name: "the pending-question count",
            reading: supplements.questions,
          },
        ]
      : []),
  ];
  // The strip's own figures from those reads, each with its chip: the
  // roster always, the queues when its needs-you figure is theirs.
  const stripSources = [
    supplementSource(MACHINES_SOURCE, machines),
    ...(stripQueues !== null
      ? [
          supplementSource(GATES_SOURCE, supplements.gates),
          supplementSource(QUESTIONS_SOURCE, supplements.questions),
        ]
      : []),
  ];

  return (
    // `overflow-x-auto`: a wide detail panel scrolls instead of stranding its
    // links off-screen. Vertical scroll comes from the coord layout's <main>.
    <div
      className="p-3 sm:p-6 space-y-4 overflow-x-auto"
      data-testid="coord-home-page"
      data-ui-bridge-id="coord-home"
    >
      {/* Presentation mode only (D1, "captions before data"): what this page
          shows and why it matters, ahead of the strip; then, after a failed
          refresh, that what follows is the last reading. Operator mode
          renders neither, so R1's "the page opens with its health strip"
          holds for the operator. */}
      <Caption id="coordination-overview.page" />
      <PageProvenance reading={reading} />
      <KeptReadingNotice reading={reading} failure={failure} others={others} />
      <HomeStripSection
        strip={
          presenting
            ? strip
            : {
                ...strip,
                headline: operatorHeadline(
                  strip,
                  needsKindSplit(shown.needsMe),
                  waiting.questions,
                  stale || waiting.failed
                ),
                badges: operatorBadges(view, strip, shortLine !== null),
              }
        }
        shortLine={shortLine}
        tenantName={tenantName}
        tenantId={view?.tenantId ?? null}
        stale={stale}
        generatedAt={view?.generatedAt ?? null}
        failure={failure}
        onRefresh={refreshAll}
        extraSources={stripSources}
      />
      {(!hasRead || !view) && (
        <p
          className="m-0 text-sm text-muted-foreground"
          data-testid="coord-home.unread"
        >
          {lastError
            ? `Coord's project state could not be read: ${failure}. Every count on this page is a dash, not a zero.`
            : "Reading coord's project state…"}
        </p>
      )}
      <NeedsYouSection
        needs={shown.needsMe}
        gates={supplements.gates}
        questions={supplements.questions}
        waiting={leavesOut && !presenting ? waiting : null}
        stale={stale}
        generatedAt={generatedAt}
      />
      <DegradingSection
        deg={shown.degradations}
        machines={machines}
        sources={shown.doesNotKnow}
        stale={stale}
        generatedAt={generatedAt}
      />
      <OnTrackSection
        onTrack={shown.onTrack}
        links={
          // Operator mode only, and the subprojects line has its own read
          // (plan 2026-11-08-subprojects-group-sessions-gates-and-plans-and-say-why-one-stalled
          // F3): none of these pages is presentation-ready, so while
          // presenting neither the lines nor that read exist.
          <OperatorOnly>
            <StalledSubprojectsLine />
            <p className="m-0 text-sm text-muted-foreground">
              Finished work:{" "}
              <Link href="/admin/coord/lands" className="underline">
                what landed
              </Link>{" "}
              ·{" "}
              <Link href="/admin/coord/verification" className="underline">
                what was checked
              </Link>
            </p>
          </OperatorOnly>
        }
        stale={stale}
        generatedAt={generatedAt}
      />
      <CorrectSection
        correctness={shown.correctness}
        expanded={correctOpen}
        onToggle={() => setCorrectOpen((o) => !o)}
        stale={stale}
        generatedAt={generatedAt}
      />
      <DoesNotKnowSection
        sources={shown.doesNotKnow}
        planes={shown.degradations.planes}
        stale={stale}
        generatedAt={generatedAt}
      />
    </div>
  );
}
