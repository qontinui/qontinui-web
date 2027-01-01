/**
 * The order of the page's requests: on arrival, on Refresh and on a poll tick
 * (plan `2026-12-30-web-gates-page-is-one-component-with-seven-jobs`). The
 * reads live in different hooks, and the order in which the page calls those
 * hooks is the order in which the first requests go out.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { DevOverviewQuery } from "@/services/admin-dev-service";
import { answer, gate } from "./__fixtures__/gates";

const sent = vi.hoisted(() => [] as string[]);
const LINKED = gate(2);
const SEARCHED = gate(3);

vi.mock("@/services/admin-dev-service", () => ({
  adminDevService: {
    getOverview: async (q: DevOverviewQuery = {}) => {
      const name = q.gateId
        ? LINKED.gate_id === q.gateId
          ? "linked"
          : "id lookup"
        : q.limit === 1
          ? q.muted
            ? "muted chip"
            : "chip"
          : "list";
      sent.push(q.refresh ? `${name} (refresh)` : name);
      return answer(
        [gate(1), LINKED, SEARCHED].filter(
          (g) => !q.gateId || g.gate_id === q.gateId
        ),
        q
      );
    },
  },
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(`gate=${LINKED.gate_id}`),
}));
vi.mock("../_shared/useClearanceRuleSet", async () => {
  const { useEffect } = await import("react");
  return {
    useClearanceRuleSet: () => {
      useEffect(() => {
        sent.push("clearance rules");
      }, []);
      return null;
    },
  };
});
vi.mock("./_components/GateActions", () => ({ GateActions: () => null }));
vi.mock("./_components/RolloutPanel", () => ({ RolloutPanel: () => null }));

import CoordGatesPage from "./page";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  sent.length = 0;
});
afterEach(() => vi.useRealTimers());

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** What was sent since the last call. */
const taken = () => sent.splice(0);

it("the requests go out in one fixed order on arrival, on a search, on Refresh and on a poll", async () => {
  // Break: call the list hook before the Linked gate's, or the chips' before
  // the list's; or reorder the reads of Refresh or of the poll tick.
  render(<CoordGatesPage />);
  await pass(10);
  expect(taken()).toEqual([
    "clearance rules",
    "linked",
    "list",
    "chip",
    "muted chip",
  ]);

  fireEvent.change(screen.getByTestId("gates-search"), {
    target: { value: SEARCHED.gate_id },
  });
  await pass(310);
  expect(taken()).toEqual(["id lookup", "list"]);

  fireEvent.click(screen.getByTestId("gates-refresh"));
  await pass(10);
  expect(taken()).toEqual([
    "list (refresh)",
    "chip (refresh)",
    "muted chip (refresh)",
    "linked (refresh)",
    "id lookup (refresh)",
  ]);

  await pass(45_000);
  expect(taken()).toEqual(["linked", "chip", "muted chip", "list"]);
});
