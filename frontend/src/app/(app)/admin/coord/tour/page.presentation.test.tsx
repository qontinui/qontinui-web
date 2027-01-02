/**
 * /admin/coord/tour in presentation mode — the proof that registers it
 * presentation-ready (plan `2026-10-23-console-presentation-spaces` Phase 8;
 * `presentationReadiness.ts` names this file).
 *
 * The REAL page over the REAL readiness registry, rendered with Phase 1's
 * helper under the real UI Bridge provider. Presenting, the page reads
 * nothing, so there is no data source to mock; and every expectation below is derived from
 * `PRESENTATION_READY_ROUTES`, so a stop whose phase registers its page joins
 * the tour — and this proof keeps passing — with no edit here.
 *
 * `expectPresentationSafe` fails on an enabled control that is not
 * navigation-only, a lens link without `?present=1`, a write or undeclared
 * UI Bridge registration, a cost, a missing caption, or an identity. Beyond
 * it, this file pins what the tour page promises: every stop in tour order,
 * the ones it leaves out named; no link to a stop that cannot be presented;
 * the start link and each stop's link carrying the presentation and the tour
 * marker; and those links registered with the UI Bridge as navigation-only.
 */

import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  LENS_SURFACES,
  TOUR_LINK_ACTION_DESCRIPTION,
  TOUR_SURFACE,
  isPresentationReady,
  presentationHref,
  tourStart,
  type CaptionKey,
} from "@/components/presentation";
import {
  expectPresentationSafe,
  renderInPresentationMode,
  type UiBridgeRegistryView,
} from "@/test/presentation";
import TourPage from "./page";

/** Each stop and whether the real registry lets the tour reach it. */
const STOPS = LENS_SURFACES.map((surface) => ({
  surface,
  ready: isPresentationReady(surface.route),
}));
const FIRST_READY = STOPS.find((stop) => stop.ready) ?? null;

/** Every caption the page renders over the real registry. */
const CAPTIONS: CaptionKey[] = [
  "tour.page",
  ...STOPS.filter((s) => s.ready).map((s) => s.surface.captionKey),
];

function registryOf(view: { uiBridge: unknown }): UiBridgeRegistryView {
  const observed = view.uiBridge as { registry?: UiBridgeRegistryView };
  if (!observed.registry) throw new Error("no UI Bridge registry was read");
  return observed.registry;
}

describe("/admin/coord/tour in presentation mode", () => {
  it("is registered presentation-ready, so presenting never withholds it and the tour can lead back to it", () => {
    expect(isPresentationReady(TOUR_SURFACE.route)).toBe(true);
    expect(tourStart()?.href).toBe("/admin/coord/tour?present=1&tour=1");
  });

  it("is safe to show: its captions, every stop, no control but a tour link, no cost, no identity", () => {
    const view = renderInPresentationMode(<TourPage />);
    expect(screen.getByTestId("coord-tour-page")).toBeTruthy();
    // Not vacuous: the registry this proof reads has a stop the tour reaches.
    expect(FIRST_READY).not.toBeNull();
    expectPresentationSafe(view, { captions: CAPTIONS });
  });

  it("lists the stops it opens in tour order, then names the ones it leaves out", () => {
    const view = renderInPresentationMode(<TourPage />);
    const shown = STOPS.filter((s) => s.ready);
    const items = within(
      screen.getByTestId("coord-tour-stop-list")
    ).getAllByRole("listitem");
    expect(items.map((li) => li.getAttribute("data-tour-stop"))).toEqual(
      shown.map((s) => s.surface.id)
    );
    items.forEach((li, i) =>
      expect(li).toHaveTextContent(shown[i]!.surface.title)
    );
    expect(
      [
        ...view.container.querySelectorAll(
          '[data-tour-stop-state="not-presentable"]'
        ),
      ].map((n) => n.textContent)
    ).toEqual(STOPS.filter((s) => !s.ready).map((s) => s.surface.title));
  });

  it("links only into the tour: the start, then each stop it can present", () => {
    const view = renderInPresentationMode(<TourPage />);
    const shown = STOPS.filter((s) => s.ready);
    expect(
      [...view.container.querySelectorAll("a[href]")].map((a) =>
        a.getAttribute("href")
      )
    ).toEqual(
      [FIRST_READY!, ...shown].map(
        (s) => `${presentationHref(s.surface.route)}&tour=1`
      )
    );
    expect(screen.getByTestId("coord-tour-start-link")).toHaveTextContent(
      "Start the tour"
    );
  });

  it("registers the start and every stop's link with the UI Bridge as navigation-only", () => {
    const view = renderInPresentationMode(<TourPage />);
    const elements = registryOf(view).getAllElements();
    const links = [
      ["coord-tour-start", "coord-tour-start-link"],
      ...STOPS.filter((s) => s.ready).map((s) => [
        `coord-tour-stop-${s.surface.id}`,
        `coord-tour-stop-link-${s.surface.id}`,
      ]),
    ];
    for (const [id, testId] of links) {
      const element = elements.find((e) => e.id === id);
      expect(element?.element, id).toBe(screen.getByTestId(testId!));
      expect(Object.values(element?.customActions ?? {}), id).toEqual([
        expect.objectContaining({
          id: "open",
          effect: "read",
          description: TOUR_LINK_ACTION_DESCRIPTION,
        }),
      ]);
    }
  });
});
