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
      name: "Shipped in 84 days: 22 of 173 final verdicts did not hold →",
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

  it("shows 28 days as counts only while it holds under 30 final verdicts", async () => {
    await renderPage(readCorrectness());
    expect(line("28d")).toHaveTextContent(
      /^Shipped in the last 28 days, checked so far: 2 of 600, 1 of 2 final verdicts held$/
    );
    expect(line("28d")).not.toHaveTextContent(/%|interval/);
  });

  it("shows no 28-day rate at 29 final verdicts", async () => {
    await renderPage(
      readCorrectness({
        d28: { verified: 29, survived: 29, refuted: 0, rate: 1, ci: [0.9, 1] },
      })
    );
    expect(line("28d")).toHaveTextContent(
      /^Shipped in the last 28 days, checked so far: 29 of 600, 29 of 29 final verdicts held$/
    );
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
      "Shipped in the last 28 days: Independently checked 31 of 600 shipped (5%); of those with a final verdict, 27 of 30 held (90%, 95% interval 74–97%)"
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
      "Shipped in the last 28 days, checked so far: 0 of 600, 0 of 0 final verdicts held — no verdicts in window"
    );
    expect(line("did-not-hold")).toHaveTextContent(
      /^Shipped in 84 days: No final verdicts yet$/
    );
    expect(line("newest")).toHaveTextContent(
      "Newest independent verdict: none recorded"
    );
    expect(screen.getByTestId("coord-home.correct")).not.toHaveTextContent("%");
  });

  it("names a refuted check outside the random draws, with its link, over no final verdict", async () => {
    const none = { verified: 2, survived: 0, refuted: 0, otherRefuted: 2 };
    await renderPage(readCorrectness({ d28: none, d84: none }));
    // The checks are counted, so no line may say there were none.
    expect(line("84d")).toHaveTextContent(
      "Independently checked 2 of 1273 shipped (≤1%); none has a final verdict yet"
    );
    expect(line("28d")).toHaveTextContent(
      /^Shipped in the last 28 days, checked so far: 2 of 600, none with a final verdict yet$/
    );
    expect(
      within(line("did-not-hold")).getByRole("link", {
        name: "Shipped in 84 days: No final verdicts yet; 2 requested or rechecked checks did not hold →",
      })
    ).toHaveAttribute("href", DRILL);
  });

  it("says every shipped unit was checked, as 100%", async () => {
    await renderPage(readCorrectness({ d84: { population: 179 } }));
    expect(row()).toHaveTextContent(
      "Not independently checked: 0 of 179 shipped in 84 days"
    );
    expect(line("84d")).toHaveTextContent("checked 179 of 179 shipped (100%)");
  });

  it("rounds no share to an end it did not reach", async () => {
    await renderPage(
      readCorrectness({
        d84: {
          verified: 2,
          survived: 1,
          refuted: 1,
          rate: 0.5,
          ci: [0.095, 0.905],
        },
      })
    );
    expect(line("84d")).toHaveTextContent("checked 2 of 1273 shipped (≤1%)");
  });

  it("says nothing shipped, never 0 of 0", async () => {
    const empty = { population: 0, verified: 0, survived: 0, refuted: 0 };
    await renderPage(readCorrectness({ d28: empty, d84: empty }));
    expect(row()).toHaveTextContent("Nothing shipped in 84 days to check");
    expect(line("84d")).toHaveTextContent(/^84 days: nothing shipped/);
    expect(line("28d")).toHaveTextContent(/^Last 28 days: nothing shipped$/);
    expect(screen.getByTestId("coord-home.correct")).not.toHaveTextContent(
      "0 of 0"
    );
  });

  const good = readCorrectness();
  /** `good` with `over` replacing fields of its 84-day window. */
  const with84 = (over: Record<string, unknown>) => ({
    ...good,
    inputs: {
      ...good.inputs,
      windows: {
        ...good.inputs.windows,
        "84d": { ...good.inputs.windows["84d"], ...over },
      },
    },
  });
  const cal84 = good.inputs.windows["84d"].trust_calibration;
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
    ["a population its coverage disagrees with", with84({ population: 9 })],
    [
      "no count outside the random draws",
      with84({ trust_calibration: { ...cal84, non_random: undefined } }),
    ],
    [
      "a share its counts disagree with",
      with84({
        independent_verification_coverage: {
          ...good.inputs.windows["84d"].independent_verification_coverage,
          value: 0.9,
        },
      }),
    ],
    [
      "a rate its counts disagree with",
      with84({ trust_calibration: { ...cal84, value: 0.1 } }),
    ],
    [
      "no newest-verdict field",
      { ...good, inputs: { ...good.inputs, newest_verdict_at: undefined } },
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
      "Not known — coord served a reading this page could not use."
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
      expect(
        within(row()).getByTitle(new RegExp(`\\(${reason}\\)$`))
      ).toBeInTheDocument();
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
      "0 have a final verdict — none yet on work shipped in this window"
    );
    const section = screen.getByTestId("coord-home.correct");
    expect(section).not.toHaveTextContent(/globex|pick 84d there/);
    expect(section.querySelector(`a[href="${DRILL}"]`)).toBeNull();
  });

  it("presents a check that did not hold without an arrow to no link", async () => {
    serve(readCorrectness());
    renderInPresentationMode(<CoordHomePage />);
    await delivered();
    expect(line("did-not-hold")).toHaveTextContent(
      /^Shipped in 84 days: 22 of 173 final verdicts did not hold$/
    );
  });
});
