"use client";

import { Fragment } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import {
  Caption,
  TourLink,
  isReachableStop,
  usePresentationMode,
  type TourStop,
} from "@/components/presentation";
import { cn } from "@/lib/utils";

/**
 * The stops the tour opens, in order, and the pages it leaves out (plan
 * `2026-10-23-console-presentation-spaces` D5, Phase 8).
 *
 * Each stop's title is a tour link, so the operator can look at one stop
 * before a demo, or take the tour up again in the middle. The numbers count
 * the stops the tour opens, as the tour bar's "Stop k of N" does, so one stop
 * has one number. Each carries its own page's sentence; why it matters is
 * said by the page itself when the tour gets there.
 *
 * A page that cannot be presented is never a stop and never a tour link, and
 * it is named rather than dropped. Its own page opens from here in operator
 * mode only.
 */
export function TourStopList({ stops }: { stops: readonly TourStop[] }) {
  const { presenting } = usePresentationMode();
  const ready = stops.filter(isReachableStop);
  const leftOut = stops.filter((stop) => !isReachableStop(stop));
  return (
    <section className="space-y-2" data-testid="coord-tour-stops">
      {ready.length > 0 && (
        <>
          <h2
            className={cn(
              "font-semibold",
              presenting ? "text-xl" : "text-base"
            )}
            data-testid="coord-tour-stop-count"
          >
            {ready.length} {ready.length === 1 ? "stop" : "stops"}
          </h2>
          {!presenting && (
            <p className="text-sm text-muted-foreground">
              Each one opens the tour at that page. Tour in the menu brings
              you back here.
            </p>
          )}
          <ol
            className="m-0 list-none divide-y divide-border p-0"
            data-testid="coord-tour-stop-list"
          >
            {ready.map((stop, i) => (
              <li
                key={stop.surface.id}
                className="flex items-baseline gap-3 py-2"
                data-tour-stop={stop.surface.id}
                data-tour-stop-state="ready"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "w-4 shrink-0 text-right text-muted-foreground tabular-nums",
                    presenting ? "text-lg" : "text-sm"
                  )}
                >
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <h3
                    className={cn(
                      "font-semibold",
                      presenting ? "text-lg" : "text-sm"
                    )}
                  >
                    <TourLink
                      bridgeId={`coord-tour-stop-${stop.surface.id}`}
                      bridgeLabel={`Open the tour at the ${stop.surface.title} stop`}
                      href={stop.href}
                      className="inline-flex min-h-11 items-center gap-1 underline-offset-4 hover:underline sm:min-h-7"
                      data-testid={`coord-tour-stop-link-${stop.surface.id}`}
                    >
                      {stop.surface.title}
                      <ChevronRight
                        aria-hidden="true"
                        className="h-4 w-4 text-muted-foreground"
                      />
                    </TourLink>
                  </h3>
                  <Caption
                    id={stop.surface.captionKey}
                    untitled
                    persistent
                    brief
                  />
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
      {leftOut.length > 0 && (
        <p
          className={cn(
            "m-0 border-t border-border pt-3 text-muted-foreground",
            presenting ? "text-base" : "text-sm"
          )}
          data-testid="coord-tour-left-out"
        >
          Not in this tour yet:{" "}
          {leftOut.map((stop, i) => (
            <Fragment key={stop.surface.id}>
              {i > 0 && ", "}
              <span
                className="font-medium text-foreground"
                data-tour-stop={stop.surface.id}
                data-tour-stop-state="not-presentable"
              >
                {presenting ? (
                  stop.surface.title
                ) : (
                  <Link
                    href={stop.surface.route}
                    className="underline underline-offset-4"
                  >
                    {stop.surface.title}
                  </Link>
                )}
              </span>
            </Fragment>
          ))}
          .
          {!presenting &&
            (leftOut.length === 1
              ? " This page is not prepared for presentation, so the tour skips it."
              : " These pages are not prepared for presentation, so the tour skips them.")}
        </p>
      )}
    </section>
  );
}
