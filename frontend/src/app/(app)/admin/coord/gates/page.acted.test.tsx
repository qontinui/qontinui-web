/**
 * What a manual Refresh does for a gate whose decisions are withheld after an
 * action (plan `2026-12-30-web-gates-page-is-one-component-with-seven-jobs`,
 * Phase 1). The reach test covers the re-read itself; these two rules had no
 * page test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { DevOverviewQuery } from "@/services/admin-dev-service";
import { RECONNECTING, answer, gate } from "./__fixtures__/gates";

const getOverview = vi.hoisted(() => vi.fn());
vi.mock("@/services/admin-dev-service", () => ({
  adminDevService: { getOverview },
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./_components/GateActions", () => ({
  GateActions: ({
    gate: g,
    onActed,
  }: {
    gate: { gate_id: string };
    onActed: () => void;
  }) => (
    <button data-testid={`act-${g.gate_id}`} onClick={() => onActed()}>
      act
    </button>
  ),
}));
vi.mock("../_shared/useClearanceRuleSet", () => ({
  useClearanceRuleSet: () => null,
}));
vi.mock("./_components/RolloutPanel", () => ({ RolloutPanel: () => null }));

import CoordGatesPage from "./page";

const rows = [gate(1), gate(2), gate(3)];
const target = rows[1]!;
const byIdReads = () =>
  getOverview.mock.calls.filter(
    ([q]: [DevOverviewQuery]) => q.gateId === target.gate_id
  ).length;

/** What is away: the by-id reads, and the list reads. */
let away = { byId: false, list: false };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  away = { byId: false, list: false };
  getOverview.mockReset();
  getOverview.mockImplementation(async (q: DevOverviewQuery = {}) =>
    q.gateId
      ? answer(
          rows.filter((g) => g.gate_id === q.gateId),
          q,
          away.byId ? RECONNECTING : {}
        )
      : answer(rows, q, away.list ? RECONNECTING : {})
  );
});
afterEach(() => vi.useRealTimers());

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function actOnTarget() {
  render(<CoordGatesPage />);
  away.byId = true;
  fireEvent.click(await screen.findByTestId(`act-${target.gate_id}`));
  await waitFor(() => expect(byIdReads()).toBe(1));
  await pass(0);
  expect(screen.getByTestId("gates-actions-withheld").textContent).toBe(
    "Waiting for a fresh read"
  );
}

describe("Refresh and a gate whose decisions are withheld", () => {
  it("a fresh Refresh begun after the action gives the decisions back and ends the re-reads", async () => {
    // Break: do not release on a fresh Refresh; or release only the reason and
    // leave the 5 s re-reads running.
    await actOnTarget();
    fireEvent.click(screen.getByTestId("gates-refresh"));
    await screen.findByTestId(`act-${target.gate_id}`);
    expect(screen.queryByTestId("gates-actions-withheld")).toBeNull();
    const reads = byIdReads();
    await pass(16_000);
    expect(byIdReads()).toBe(reads);
  });

  it("a Refresh starts the re-reads the page had given up on again", async () => {
    // Break: leave the count of failed re-reads alone on Refresh.
    await actOnTarget();
    // A list that is a kept copy too: this Refresh cannot release the gate.
    away.list = true;
    for (let i = 0; i < 25; i++) await pass(5_000);
    expect(screen.getByTestId("gates-actions-withheld").textContent).toBe(
      "No fresh read yet; Refresh to retry"
    );
    expect(byIdReads()).toBe(24);
    await pass(10_000);
    expect(byIdReads()).toBe(24);
    fireEvent.click(screen.getByTestId("gates-refresh"));
    await pass(5_100);
    expect(byIdReads()).toBe(25);
    expect(screen.getByTestId("gates-actions-withheld").textContent).toBe(
      "Waiting for a fresh read"
    );
  });
});
