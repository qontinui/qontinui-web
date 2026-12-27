/**
 * /admin/coord/home, the Correct? row over coord's reading — plan
 * `2026-12-09-project-state-reports-the-verification-door-absent-while-it-answers`
 * Phase 2. Every test enters through the page render, with coord's body as
 * the door serves it (`__fixtures__/correctnessInputs`).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderInPresentationMode } from "@/test/presentation";
import { readCorrectness } from "@/components/admin/coord/__fixtures__/correctnessInputs";
import { fullBody } from "./__fixtures__/presentationFixture";
import { resetSupplements } from "./__fixtures__/supplementReads";

const httpFetch = vi.fn();
vi.mock("@/services/service-factory", async () => {
  const s = await import("./__fixtures__/supplementReads");
  return {
    httpClient: s.homeTransport(
      (...args: unknown[]) => httpFetch(...args) as Promise<Response>
    ),
  };
});

vi.mock("@/contexts/tenant-context", async () => {
  const f = await import("./__fixtures__/presentationFixture");
  return {
    useTenant: () => ({
      tenants: [{ id: f.TENANT_ID, name: f.TENANT_NAME }],
      activeTenantId: f.TENANT_ID,
      loading: false,
      error: null,
    }),
  };
});

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/admin/coord/home",
}));

import CoordHomePage from "./page";

function serve(correctness: unknown) {
  httpFetch.mockImplementation(
    async () => new Response(JSON.stringify(fullBody({ correctness })))
  );
}

async function delivered() {
  await waitFor(() =>
    expect(screen.queryByTestId("coord-home.unread")).not.toBeInTheDocument()
  );
}

/** The operator's page over `correctness`. */
async function renderPage(correctness: unknown) {
  serve(correctness);
  render(<CoordHomePage />);
  await delivered();
}

const row = () => screen.getByTestId("coord-home.correct.row");
const line = (id: string) => screen.getByTestId(`coord-home.correct.${id}`);
const DRILL = "/admin/coord/verification";

/** No figure and no reading anywhere in the section. */
function expectNoReading() {
  expect(
    screen.queryByTestId("coord-home.correct.reading")
  ).not.toBeInTheDocument();
  expect(row()).not.toHaveTextContent(/\d/);
}

describe("/admin/coord/home — the Correct? row over coord's reading", () => {
  beforeEach(() => {
    httpFetch.mockReset();
    resetSupplements();
  });

  it("leads with what was not checked, then 84 days, the legend, the checks that did not hold, 28 days and the newest verdict", async () => {
    await renderPage(readCorrectness());
    expect(row()).toHaveTextContent(
      "Not independently checked: 1094 of 1273 shipped in 84 days"
    );
    // The word "read" is what the lead replaces.
    expect(row().querySelector("[data-status-kind]")).toBeNull();

    expect(line("84d")).toHaveTextContent(
      "84 days: Independently checked 179 of 1273 shipped (14%); of those with a final verdict, 151 of 173 held (87%, 95% interval 82–91%) (pick 84d there)"
    );
    expect(within(line("84d")).getByRole("link")).toHaveAttribute(
      "href",
      DRILL
    );
    const refuted = within(line("did-not-hold")).getByRole("link", {
      name: "22 of 173 final verdicts did not hold →",
    });
    expect(refuted).toHaveAttribute("href", DRILL);
    expect(line("newest")).toHaveTextContent(/^Newest independent verdict: /);
    expect(line("newest").querySelector("time")).toHaveAttribute(
      "datetime",
      "2026-12-08T09:00:00Z"
    );

    const order = ["84d", "legend", "did-not-hold", "28d", "newest"];
    expect(
      Array.from(screen.getByTestId("coord-home.correct.reading").children).map(
        (el) => el.getAttribute("data-testid")
      )
    ).toEqual(order.map((id) => `coord-home.correct.${id}`));
  });

  // Coord's body written out, not built by the fixture, so the row is held to
  // the wire's own names.
  it("reads the block exactly as coord serializes it", async () => {
    await renderPage({
      state: "read",
      reason: null,
      inputs: {
        windows: {
          "28d": {
            window: {
              days: 28,
              from: "2026-11-29T14:39:00+00:00",
              to: "2026-12-27T14:39:00+00:00",
            },
            generated_at: "2026-12-27T14:39:00+00:00",
            population: 420,
            trust_calibration: {
              value: null,
              ci95_low: null,
              ci95_high: null,
              survived: 0,
              refuted: 0,
              n: 0,
              population: 420,
              method: "wilson+fpc",
              reason: "no verdicts in window",
              non_random: { survived: 0, refuted: 0 },
            },
            independent_verification_coverage: {
              value: 0,
              verified_disjoint: 0,
              population: 420,
              reason: null,
            },
          },
          "84d": {
            window: {
              days: 84,
              from: "2026-10-04T14:39:00+00:00",
              to: "2026-12-27T14:39:00+00:00",
            },
            generated_at: "2026-12-27T14:39:00+00:00",
            population: 1264,
            trust_calibration: {
              value: 0.827,
              ci95_low: 0.777,
              ci95_high: 0.868,
              survived: 182,
              refuted: 38,
              n: 220,
              population: 1264,
              method: "wilson+fpc",
              reason: null,
              non_random: { survived: 4, refuted: 1 },
            },
            independent_verification_coverage: {
              value: 0.1796,
              verified_disjoint: 227,
              population: 1264,
              reason: null,
            },
          },
        },
        series_28d: [],
        newest_verdict_at: "2026-12-26T09:00:00.123456+00:00",
      },
    });
    expect(row()).toHaveTextContent(
      "Not independently checked: 1037 of 1264 shipped in 84 days"
    );
    expect(line("84d")).toHaveTextContent(/182 of 220 held \(83%/);
    expect(line("did-not-hold")).toHaveTextContent(
      "38 of 220 final verdicts did not hold; 1 requested or rechecked check did not hold"
    );
    expect(line("newest").querySelector("time")).toHaveAttribute(
      "datetime",
      "2026-12-26T09:00:00.123456+00:00"
    );
  });

  it("shows 28 days as counts only while it holds under 30 final verdicts", async () => {
    await renderPage(readCorrectness());
    expect(line("28d")).toHaveTextContent(
      /^Last 28 days so far: 2 of 600 checked, 1 of 2 held$/
    );
    expect(line("28d")).not.toHaveTextContent(/%|interval/);
  });

  it("shows the 28-day rate from 30 final verdicts on", async () => {
    await renderPage(
      readCorrectness({
        d28: {
          verified: 31,
          survived: 27,
          refuted: 3,
          rate: 0.9,
          ci: [0.74, 0.97],
        },
      })
    );
    expect(line("28d")).toHaveTextContent(
      "Last 28 days: Independently checked 31 of 600 shipped (5%); of those with a final verdict, 27 of 30 held (90%, 95% interval 74–97%)"
    );
  });

  it("shows counts and coord's reason over no verdicts, never 0%", async () => {
    const none = { verified: 0, survived: 0, refuted: 0 };
    await renderPage(readCorrectness({ d28: none, d84: none, newest: null }));
    expect(row()).toHaveTextContent(
      "Not independently checked: 1273 of 1273 shipped in 84 days"
    );
    expect(line("84d")).toHaveTextContent(
      "Independently checked 0 of 1273 shipped; 0 have a final verdict — no verdicts in window"
    );
    expect(line("28d")).toHaveTextContent(
      "Last 28 days so far: 0 of 600 checked, 0 of 0 held — no verdicts in window"
    );
    expect(line("did-not-hold")).toHaveTextContent(
      /^No final verdict to hold or not$/
    );
    expect(line("newest")).toHaveTextContent(
      "Newest independent verdict: not served"
    );
    expect(screen.getByTestId("coord-home.correct")).not.toHaveTextContent("%");
  });

  it("names a refuted check outside the random draws, with its link, over no final verdict", async () => {
    const none = { verified: 2, survived: 0, refuted: 0, otherRefuted: 2 };
    await renderPage(readCorrectness({ d84: none }));
    expect(
      within(line("did-not-hold")).getByRole("link", {
        name: "No final verdict to hold or not; 2 requested or rechecked checks did not hold →",
      })
    ).toHaveAttribute("href", DRILL);
  });

  it("rounds no share to an end it did not reach", async () => {
    await renderPage(
      readCorrectness({ d84: { verified: 2, survived: 1, refuted: 1 } })
    );
    expect(line("84d")).toHaveTextContent("checked 2 of 1273 shipped (≤1%)");
  });

  const good = readCorrectness();
  it.each([
    ["no inputs", { state: "read", reason: null }],
    ["null inputs", { ...good, inputs: null }],
    [
      "one window only",
      {
        ...good,
        inputs: {
          ...good.inputs,
          windows: { "84d": good.inputs.windows["84d"] },
        },
      },
    ],
    [
      "a missing count",
      {
        ...good,
        inputs: {
          ...good.inputs,
          windows: {
            ...good.inputs.windows,
            "84d": {
              ...good.inputs.windows["84d"],
              independent_verification_coverage: { value: 0.1, reason: null },
            },
          },
        },
      },
    ],
    [
      "a newest verdict that is no time",
      { ...good, inputs: { ...good.inputs, newest_verdict_at: "soon" } },
    ],
    [
      "counts that disagree",
      {
        ...good,
        inputs: {
          ...good.inputs,
          windows: {
            ...good.inputs.windows,
            "28d": {
              ...good.inputs.windows["28d"],
              trust_calibration: {
                ...good.inputs.windows["28d"].trust_calibration,
                n: 9,
              },
            },
          },
        },
      },
    ],
  ])("renders a read block with %s as not read", async (_label, body) => {
    await renderPage(body);
    expect(screen.getByTestId("coord-home.correct")).toHaveAttribute(
      "data-block-state",
      "unknown"
    );
    expect(row()).toHaveTextContent(
      "Not known — coord gave no reading of trust calibration."
    );
    expectNoReading();
    expect(screen.getByTestId("coord-home.strip.health")).toHaveTextContent(
      "The correctness check is unknown."
    );
  });

  it.each([
    ["timeout", /^verified workTimed out — coord did not finish reading/],
    [
      "PG pool acquire: connection refused",
      /^verified workCoord could not look — /,
    ],
  ])(
    "says %p in plain words, with coord's own on hover",
    async (reason, words) => {
      await renderPage({ state: "could_not_read", reason, inputs: null });
      expect(row()).toHaveTextContent(words);
      expect(row()).not.toHaveTextContent(reason);
      expect(within(row()).getByTitle(reason)).toBeInTheDocument();
      expectNoReading();
      // …and on the detail's last line.
      fireEvent.click(within(row()).getByRole("button"));
      expect(row()).toHaveTextContent(reason);
    }
  );

  it("presents the figures without coord's own words or an instruction to a page that cannot be presented", async () => {
    const none = {
      verified: 0,
      survived: 0,
      refuted: 0,
      reason: "globex probe found nothing",
    };
    serve(readCorrectness({ d84: none }));
    renderInPresentationMode(<CoordHomePage />);
    await delivered();
    expect(line("84d")).toHaveTextContent(
      "0 have a final verdict — none recorded in this window"
    );
    const section = screen.getByTestId("coord-home.correct");
    expect(section).not.toHaveTextContent(/globex|pick 84d there/);
    expect(section.querySelector(`a[href="${DRILL}"]`)).toBeNull();
  });
});
