import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchLedger: vi.fn(),
  fetchLedgerCsv: vi.fn(),
}));
vi.mock("../../_lib/effort-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...api,
}));
const saveBlob = vi.hoisted(() => vi.fn());
vi.mock("@/components/overview/save-blob", () => ({ saveBlob }));

import {
  NO_FILTER,
  type LedgerPage,
  type LedgerRow,
} from "../../_lib/effort-api";
import type { PhaseChoice } from "../../_lib/effort";
import { Ledger } from "./Ledger";

const PHASES = [{ id: "p1", code: "A1", name: "Discovery" }];

const row = (over: Partial<LedgerRow>): LedgerRow => ({
  kind: "cost",
  id: "c1",
  date: "2026-11-01",
  description: "Server",
  vendor: "Shop",
  category_id: "k1",
  amount_micros: 100_000_000,
  currency: "USD",
  base_micros: 92_000_000,
  hours: null,
  person: null,
  role_code: null,
  phase_id: null,
  unpriced: false,
  ...over,
});
const page = (rows: LedgerRow[], total = rows.length): LedgerPage => ({
  base_currency: "EUR",
  labour_billing: "day_rates",
  rows,
  total_rows: total,
  offset: 0,
  limit: 50,
  rates: [],
  missing_rates: [],
});

const show = (phases: PhaseChoice[] | null = PHASES) =>
  render(
    <Ledger
      projectId="t1"
      hold={false}
      refreshToken={0}
      categories={[
        {
          category: { id: "k1", name: "Hardware" },
          path: "Hardware",
        } as never,
      ]}
      categoryName={(id) => (id === "k1" ? "Hardware" : null)}
      phases={phases}
    />
  );
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const lastFilter = () => api.fetchLedger.mock.lastCall![0];

beforeEach(() => {
  vi.clearAllMocks();
  api.fetchLedger.mockResolvedValue(page([]));
});

describe("Ledger", () => {
  it("says an amount it doesn't know is not known, never 0", async () => {
    api.fetchLedger.mockResolvedValue(
      page([
        row({}),
        row({ id: "c2", description: "Chair", base_micros: null }),
        row({
          kind: "recurring",
          id: "r1",
          description: "Hosting",
          amount_micros: null,
          base_micros: null,
        }),
        row({
          kind: "effort",
          id: "t1",
          description: "",
          vendor: "",
          category_id: null,
          amount_micros: null,
          currency: null,
          base_micros: null,
          hours: "7.50",
          person: "Ana",
          role_code: "BE",
          phase_id: "p1",
          unpriced: true,
        }),
      ])
    );
    show();
    await screen.findByText("Server");
    const cells = screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => [...r.children].map((c) => c.textContent));
    expect(cells.map((c) => c.slice(3))).toEqual([
      ["$100", "€92"],
      ["$100", "no rate for USD"],
      ["amount needed", "—"],
      ["no day rate", "—"],
    ]);
    expect(cells[3]![2]).toBe("TimeAna · 7.5 h · BE · A1 Discovery");
  });

  it("says a phase isn't loaded rather than that it is another estimate's", async () => {
    api.fetchLedger.mockResolvedValue(
      page([row({ kind: "effort", hours: "1.00", phase_id: "p1" })])
    );
    show(null);
    expect(await screen.findByText(/Phase not loaded/)).toBeTruthy();
    expect(screen.queryByLabelText("Phase")).toBeNull();
  });

  it("drops a filter the chosen kind has no control for", async () => {
    show();
    await screen.findByText("Nothing recorded yet.");
    choose("Category", "k1");
    expect(screen.queryByLabelText("Phase")).toBeNull();
    choose("Show", "effort");
    await waitFor(() =>
      expect(lastFilter()).toEqual({ ...NO_FILTER, kind: "effort" })
    );
    choose("Phase", "p1");
    choose("Show", "cost");
    await waitFor(() =>
      expect(lastFilter()).toEqual({ ...NO_FILTER, kind: "cost" })
    );
    expect(await screen.findByText("Nothing matches.")).toBeTruthy();
  });

  it("shows more of a long ledger on request", async () => {
    api.fetchLedger.mockResolvedValue(page([row({})], 300));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    await waitFor(() => expect(api.fetchLedger.mock.lastCall![1]).toBe(250));
  });

  it("downloads what the filters match, and says when it can't", async () => {
    const blob = new Blob(["x"]);
    api.fetchLedgerCsv.mockResolvedValueOnce(blob);
    show();
    await screen.findByText("Nothing recorded yet.");
    choose("From", "2026-10-01");
    const button = screen.getByRole("button", { name: "Download as CSV" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() =>
      expect(saveBlob).toHaveBeenCalledWith(blob, "costs-ledger.csv")
    );
    expect(api.fetchLedgerCsv.mock.lastCall![0]).toEqual({
      ...NO_FILTER,
      from: "2026-10-01",
    });

    api.fetchLedgerCsv.mockRejectedValueOnce(new Error("502"));
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The file could not be downloaded: 502"
    );
    expect(saveBlob).toHaveBeenCalledTimes(1);
  });
});
