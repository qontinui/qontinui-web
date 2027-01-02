"use client";

/**
 * /admin/coord/tour — where the presentation tour starts (plan
 * `2026-10-23-console-presentation-spaces` D1, D5, Phase 8).
 *
 * The tour walks the REAL pages: each stop is a lens surface's own route
 * (`LENS_SURFACES`, in that order), opened in presentation mode — never
 * embedded, re-rendered or forked here. A stop's state is read from
 * `PRESENTATION_READY_ROUTES`, so a page joins the tour by itself the day its
 * phase registers it. Once started, the tour bar `PresentationLens` mounts
 * above every lens page carries the tour from stop to stop.
 *
 * Two readers share the page. The operator starts the tour here, often with
 * the audience already watching, so "Start the tour" comes first in both
 * modes, then the stops in order, each one a way in, then what the tour
 * leaves out. What only the presenter needs — how to move, how to come back,
 * why a page is left out, whether titles will show (`TourTitlesCheck`) — is
 * on screen in operator mode alone.
 *
 * Every tour link carries `?present=1` and the tour marker whichever mode the
 * page is in. Presenting, the page reads nothing; in operator mode it reads
 * the presentation scope, through the store the lens itself uses.
 *
 * Registered presentation-ready (`presentationReadiness.ts`), proven by
 * `page.presentation.test.tsx`. In operator mode the console header's crumb
 * is the page's title (`console-ui-style-guide.md` R9).
 */

import { OperatorOnly, tourStops } from "@/components/presentation";
import { TourStart } from "./_components/TourStart";
import { TourStopList } from "./_components/TourStopList";
import { TourTitlesCheck } from "./_components/TourTitlesCheck";

export default function TourPage() {
  const stops = tourStops();
  return (
    <div
      className="max-w-3xl space-y-4 p-3 sm:p-6"
      data-testid="coord-tour-page"
    >
      <TourStart stops={stops} />
      <OperatorOnly>
        <TourTitlesCheck />
      </OperatorOnly>
      <TourStopList stops={stops} />
    </div>
  );
}
