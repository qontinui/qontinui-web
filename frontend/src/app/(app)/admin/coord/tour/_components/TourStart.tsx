"use client";

import { Play } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  Caption,
  TOUR_SURFACE,
  TourLink,
  captionEntry,
  isReachableStop,
  usePresentationMode,
  type TourStop,
} from "@/components/presentation";

const START = captionEntry("tour.start");

/**
 * The top of the tour page: "Start the tour", a tour link to the first stop
 * that can be presented.
 *
 * Presenting, the page's heading stands beside it and the page's caption
 * under it: the button stays on a phone's first screen, and how the tour is
 * operated stays off the audience's. In operator mode the crumb is the title
 * (R9), and the line beside the button says which page opens and how to move.
 *
 * With no presentable stop there is nowhere to start, and the page says so in
 * a labelled line (`tour.no-stops`): never a button that leads nowhere.
 */
export function TourStart({ stops }: { stops: readonly TourStop[] }) {
  const { presenting } = usePresentationMode();
  const first = stops.find(isReachableStop) ?? null;
  const start =
    first === null ? null : (
      <TourLink
        bridgeId="coord-tour-start"
        bridgeLabel={`Start the tour at the ${first.surface.title} stop`}
        href={first.href}
        className={buttonVariants({ size: "lg" })}
        data-testid="coord-tour-start-link"
      >
        <Play aria-hidden="true" />
        {START.title}
      </TourLink>
    );
  return (
    <div className="space-y-3" data-testid="coord-tour-start">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {presenting && (
          <h2 className="text-2xl font-semibold">{TOUR_SURFACE.title}</h2>
        )}
        {start}
        {!presenting && first !== null && (
          <p
            className="m-0 min-w-0 flex-1 basis-64 text-sm text-muted-foreground"
            data-testid="coord-tour-start-hint"
          >
            Opens {first.surface.title} in presentation mode. Move with Next
            and Previous, or the arrow keys.
          </p>
        )}
      </div>
      <Caption id="tour.page" untitled />
      {first === null && (
        <div
          role="status"
          className="max-w-2xl rounded-md border border-border bg-card px-4 py-3"
          data-testid="coord-tour-no-stops"
        >
          <Caption id="tour.no-stops" level={3} persistent brief />
        </div>
      )}
    </div>
  );
}
