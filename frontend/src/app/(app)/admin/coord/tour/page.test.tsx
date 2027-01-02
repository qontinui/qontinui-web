/**
 * /admin/coord/tour over a registry the test states (plan
 * `2026-10-23-console-presentation-spaces` Phase 8). The presentation-mode
 * proof over the REAL registry is `page.presentation.test.tsx`; this file
 * pins what the page does with each shape of the registry, and in operator
 * mode — where the operator starts the tour, so every link to a stop still
 * carries the presentation and the tour.
 */

import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PresentationReadyRoute } from "@/components/presentation/presentationReadiness";

const readiness = vi.hoisted(() => ({
  routes: [] as PresentationReadyRoute[],
}));
vi.mock(
  "@/components/presentation/presentationReadiness",
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import("@/components/presentation/presentationReadiness")
      >();
    return {
      ...real,
      isPresentationReady: (pathname: string) =>
        real.isPresentationReady(pathname, readiness.routes),
    };
  }
);

const scopeRead = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/api/presentationScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/presentationScope")>()),
  fetchPresentationScope: scopeRead.load,
}));

import { FixedPresentationMode } from "@/components/presentation";
import {
  createPresentationScopeStore,
  defaultPresentationScopeStore,
} from "@/components/presentation/presentationScopeLoader";
import { TODAY, ready } from "@/test/tourBar";
import { TourTitlesCheck } from "./_components/TourTitlesCheck";
import TourPage from "./page";

function renderPage(presenting: boolean) {
  return render(
    <FixedPresentationMode presenting={presenting}>
      <TourPage />
    </FixedPresentationMode>
  );
}

const stateOf = (container: HTMLElement, id: string) =>
  container
    .querySelector(`[data-tour-stop="${id}"]`)
    ?.getAttribute("data-tour-stop-state");

/** The scope read's answer with these first-party owners (`null`: unknown). */
const scope = (owners: string[] | null) => ({
  first_party_owners: owners,
  first_party_owners_unknown_reason: owners === null ? "no answer" : null,
  confidential_terms: [],
});

const hrefs = (container: HTMLElement) =>
  [...container.querySelectorAll("a[href]")].map((a) => a.getAttribute("href"));

beforeEach(() => {
  readiness.routes = TODAY;
  defaultPresentationScopeStore.invalidate();
  scopeRead.load.mockReset();
  scopeRead.load.mockResolvedValue(scope(["acme"]));
});

describe("the tour page in operator mode", () => {
  it("leaves the title to the console's crumb (R9), and lists every stop with its state", async () => {
    const { container } = renderPage(false);
    await act(async () => {});
    expect(screen.queryByRole("heading", { name: "Tour" })).toBeNull();
    expect(
      container.querySelector('[data-presentation-caption="tour.page"]')
    ).toBeNull();
    expect(
      ["digital-twin", "coordination-overview", "agentic-activity", "ui-bridge", "dev-ops"].map(
        (id) => stateOf(container, id)
      )
    ).toEqual(["ready", "not-presentable", "not-presentable", "ready", "ready"]);
    expect(screen.getByTestId("coord-tour-stop-count")).toHaveTextContent(
      /^3 stops$/
    );
  });

  it("links the start and every stop it can present, presenting and on the tour, though the page itself is not", async () => {
    const { container } = renderPage(false);
    await act(async () => {});
    expect(hrefs(container)).toEqual([
      "/digital-twin?present=1&tour=1",
      "/digital-twin?present=1&tour=1",
      "/admin/coord/ui-bridge?present=1&tour=1",
      "/admin/coord/devops?present=1&tour=1",
      // The pages left out open in the operator view.
      "/admin/coord/home",
      "/admin/coord/spawns",
    ]);
    expect(screen.getByTestId("coord-tour-start-link")).toHaveTextContent(
      "Start the tour"
    );
    expect(screen.getByTestId("coord-tour-start-hint")).toHaveTextContent(
      "Opens Digital Twin in presentation mode."
    );
  });

  it("numbers only the stops the tour opens, as the bar's position does", async () => {
    const { container } = renderPage(false);
    await act(async () => {});
    expect(
      [...container.querySelectorAll("ol > li > span")].map(
        (n) => n.textContent
      )
    ).toEqual(["1", "2", "3"]);
  });

  it("names the pages the tour skips, and why", async () => {
    renderPage(false);
    await act(async () => {});
    expect(screen.getByTestId("coord-tour-left-out")).toHaveTextContent(
      "Not in this tour yet: Coordination overview, Agentic activity. These pages are not prepared for presentation, so the tour skips them."
    );
  });

  it("says why a stop matters only on the stop's own page", async () => {
    renderPage(false);
    await act(async () => {});
    expect(
      document.querySelector('[data-caption-part="why-it-matters"]')
    ).toBeNull();
  });
});

describe("whether titles will show in the tour, said before it starts", () => {
  it("says it is checking until the read answers, then that titles can be shown", async () => {
    renderPage(false);
    expect(screen.getByTestId("coord-tour-titles")).toHaveTextContent(
      "Checking if titles can be shown"
    );
    await act(async () => {});
    expect(screen.getByTestId("coord-tour-titles")).toHaveTextContent(
      /^Titles can be shown in the tour\.$/
    );
  });

  it("never answers for the selected project from another project's read", async () => {
    let selected = "project-a";
    const load = vi
      .fn()
      .mockResolvedValueOnce(scope(["acme"]))
      .mockReturnValue(new Promise(() => {}));
    const store = createPresentationScopeStore({
      load,
      readSelection: () => selected,
    });
    const view = render(<TourTitlesCheck store={store} />);
    await act(async () => {});
    const line = () => screen.getByTestId("coord-tour-titles");
    expect(line()).toHaveAttribute("data-tour-titles", "shown");
    selected = "project-b";
    view.rerender(<TourTitlesCheck store={store} />);
    expect(line()).toHaveAttribute("data-tour-titles", "checking");
  });

  it.each([
    [
      "the read fails",
      () => scopeRead.load.mockRejectedValue(new Error("boom at host-1")),
      "could not be read",
    ],
    [
      "the owners are unknown",
      () => scopeRead.load.mockResolvedValue(scope(null)),
      "could not be read",
    ],
    [
      "the project has no owners",
      () => scopeRead.load.mockResolvedValue(scope([])),
      "no repository owners of its own",
    ],
  ])("warns when %s, with the way to put it right", async (_, arrange, why) => {
    arrange();
    renderPage(false);
    await act(async () => {});
    const line = screen.getByTestId("coord-tour-titles");
    expect(line).toHaveAttribute("data-tour-titles", "hidden");
    expect(line).toHaveTextContent("Titles will be hidden in the tour");
    expect(line).toHaveTextContent(why);
    expect(
      within(line).getByRole("link", { name: "Open Tenant Policy" })
    ).toHaveAttribute("href", "/admin/coord/tenant-policy");
  });

  it("neither reads nor says anything while presenting: the header's notice does", async () => {
    scopeRead.load.mockRejectedValue(new Error("boom"));
    renderPage(true);
    await act(async () => {});
    expect(scopeRead.load).not.toHaveBeenCalled();
    expect(screen.queryByTestId("coord-tour-titles")).toBeNull();
  });
});

describe("the tour page in presentation mode", () => {
  it("opens with its heading and the start, then one sentence and why it matters", () => {
    renderPage(true);
    const heading = screen.getByRole("heading", { level: 2, name: "Tour" });
    const start = screen.getByTestId("coord-tour-start-link");
    const caption = document.querySelector(
      '[data-presentation-caption="tour.page"]'
    )!;
    const follows = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(heading.compareDocumentPosition(start) & follows).toBeTruthy();
    expect(start.compareDocumentPosition(caption) & follows).toBeTruthy();
    expect(
      caption.querySelector('[data-caption-part="why-it-matters"]')
    ).not.toBeNull();
  });

  it("keeps what only the presenter needs off the audience's screen", () => {
    const { container } = renderPage(true);
    expect(container).not.toHaveTextContent(
      /arrow keys|brings you back|the tour skips/
    );
    expect(hrefs(container)).not.toContain("/admin/coord/spawns");
  });

  it("names the pages left out, without a link", () => {
    renderPage(true);
    const line = screen.getByTestId("coord-tour-left-out");
    expect(line).toHaveTextContent(
      /^Not in this tour yet: Coordination overview, Agentic activity\.$/
    );
    expect(line.querySelector("a")).toBeNull();
  });
});

describe("the tour page over other registries", () => {
  it("starts at the first stop the registry lets it present", () => {
    readiness.routes = ready("/admin/coord/devops", "/admin/coord/ui-bridge");
    renderPage(true);
    expect(screen.getByTestId("coord-tour-start-link")).toHaveAttribute(
      "href",
      "/admin/coord/ui-bridge?present=1&tour=1"
    );
  });

  it("with no stop it can present, says so in a labelled line — no start link, no empty list", () => {
    readiness.routes = [];
    const { container } = renderPage(true);
    expect(screen.queryByTestId("coord-tour-start-link")).toBeNull();
    const none = screen.getByTestId("coord-tour-no-stops");
    expect(none).toHaveAttribute("role", "status");
    expect(none).toHaveTextContent("No stop can be presented yet");
    expect(container.querySelectorAll("a[href]")).toHaveLength(0);
    expect(screen.queryByTestId("coord-tour-stop-list")).toBeNull();
    // The pages are still named.
    expect(
      screen
        .getByTestId("coord-tour-left-out")
        .querySelectorAll('[data-tour-stop-state="not-presentable"]')
    ).toHaveLength(5);
  });

  it("with every stop presentable, leaves nothing out", () => {
    readiness.routes = ready(
      "/digital-twin",
      "/admin/coord/home",
      "/admin/coord/spawns",
      "/admin/coord/ui-bridge",
      "/admin/coord/devops"
    );
    renderPage(true);
    expect(screen.queryByTestId("coord-tour-left-out")).toBeNull();
    expect(screen.getByTestId("coord-tour-stop-count")).toHaveTextContent(
      /^5 stops$/
    );
  });
});
