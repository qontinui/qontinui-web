/**
 * The full-CPU line (plan
 * `2027-01-01-devops-a-host-at-full-cpu-reads-headroom-ok-because-the-computer-model-and-alerts-skip-cpu-busy`
 * Phase 4). Rows are shaped as coord's `resource_headroom_alerts.rs` `Breach`
 * serializes them: the instance key flattened, `held_since` only while held,
 * `evidence` from `resource_headroom_cpu.rs`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

const answer = vi.fn();
const asked: string[] = [];
/** The `Date` header of the next answers; `null` = the answer carries none. */
let served: number | null = null;
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify(await answer()), {
        status: 200,
        headers:
          served === null ? {} : { date: new Date(served).toUTCString() },
      });
    },
  },
}));

import { SustainedCpuLine } from "./SustainedCpuLine";

const NOW = new Date(2027, 0, 1, 17, 20, 0).getTime();
const ago = (mins: number) => new Date(NOW - mins * 60_000).toISOString();
const DEVICES = [
  { deviceId: "d-space", machineKey: "c-space", name: "spaceship" },
  { deviceId: "d-nawa", machineKey: "c-nawa", name: "nawa" },
  { deviceId: "d-nawa-wsl", machineKey: "c-nawa", name: "nawa" },
];

const cpu = (over: Record<string, unknown> = {}) => ({
  lane: "host",
  lane_instance: null,
  axis: "s13",
  basis: "cpu_busy",
  volume: null,
  grade: "breach",
  severity: "warning",
  opened_at: ago(27),
  evidence: {
    cpu_busy_permille_min: 985,
    cpu_busy_permille_latest: 999,
    threshold_permille: 980,
    points: 20,
    expected_points: 20,
    window_started_at: ago(37),
    graded_on: "cpu_busy",
    psi_cpu_state: "not_supported",
    psi_cpu_some_avg60_min: null,
    psi_threshold_pct: null,
  },
  ...over,
});
const row = (
  deviceId: string,
  breaches: unknown,
  over: Record<string, unknown> = {}
) => ({
  alert_key: `device-resource-headroom:${deviceId}`,
  kind: "device_resource_headroom_breach",
  device_id: deviceId,
  severity: "warning",
  summary: `device ${deviceId} resource headroom: s13 host cpu_busy breach`,
  // Written just after the check: the sentence must say the check's own time.
  last_seen_at: ago(0),
  resolved_at: null,
  claimed: false,
  claim: null,
  detail: { breaches, evaluated_at: ago(1), tenant_id: "t-1" },
  ...over,
});
const AGENT = { claimed: true, claim: { claimed_by: "agent:a-1" } };

async function show(
  body: unknown,
  { nowMs = NOW, tenantId = null as string | null } = {}
) {
  answer.mockResolvedValue(body);
  const view = render(
    <SustainedCpuLine devices={DEVICES} nowMs={nowMs} tenantId={tenantId} />
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return view;
}
const lines = () =>
  screen.queryAllByTestId("sustained-cpu-machine").map((n) => n.textContent);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  answer.mockReset();
  asked.length = 0;
  served = NOW;
});
afterEach(() => vi.useRealTimers());

describe("SustainedCpuLine", () => {
  it("names the machine, the served threshold, the time and who is on it", async () => {
    await show({ alerts: [row("d-space", [cpu()], AGENT)] });
    expect(lines()).toEqual([
      "spaceship: CPU at 98 % or more at coord's 17:19 check, alert open since 16:53 · an agent is on it",
    ]);
    expect(asked[0]).toBe(
      "/api/v1/operations/alerts?include_resolved=false&limit=1000&kind=device_resource_headroom_breach"
    );
  });

  it("takes the percentage from the evidence, not from the page", async () => {
    await show({
      alerts: [
        row("d-space", [cpu({ evidence: { threshold_permille: 955 } })]),
        row("d-nawa", [cpu({ evidence: undefined })]),
      ],
    });
    expect(lines()[0]).toContain(
      "CPU at 95.5 % or more at coord's 17:19 check, alert"
    );
    expect(lines()[1]).toContain(
      "CPU at its limit at coord's 17:19 check, alert"
    );
  });

  it.each([
    [true, {}, "someone is on it"],
    [false, {}, "no agent has taken it"],
    [null, {}, "handling unknown"],
    [undefined, {}, "handling unknown"],
    [false, { claims_scrape_up: false }, "handling unknown"],
  ])("claimed %s %j reads %s", async (claimed, envelope, text) => {
    await show({ alerts: [row("d-space", [cpu()], { claimed })], ...envelope });
    expect(lines()[0]!.split(" · ")[1]).toBe(text);
  });

  it.each([
    ["agent:a-1", "an agent is on it"],
    ["device:d-1:session:s-1", "an agent is on it"],
    ["operator:u-1", "someone is on it"],
  ])("a lease held by %s reads %s", async (claimed_by, text) => {
    await show({
      alerts: [
        row("d-space", [cpu()], { claimed: true, claim: { claimed_by } }),
      ],
    });
    expect(lines()[0]!.split(" · ")[1]).toBe(text);
  });

  it("says what is true of a warn: one dip, or work no longer waiting", async () => {
    const warn = (over: Record<string, unknown>) =>
      cpu({ grade: "warn", evidence: { ...cpu().evidence, ...over } });
    await show({
      alerts: [
        row("d-space", [
          warn({ cpu_busy_permille_min: 460, cpu_busy_permille_latest: 999 }),
        ]),
        row("d-nawa", [warn({ cpu_busy_permille_min: 985 })]),
      ],
    });
    expect(lines()).toEqual([
      "spaceship: CPU was at its limit, not steadily now (99.9 % busy at coord's 17:19 check), alert open since 16:53 · no agent has taken it",
      "nawa: CPU still at 98 % or more, but work is not steadily waiting for it (99.9 % busy at coord's 17:19 check), alert open since 16:53 · no agent has taken it",
    ]);
  });

  it("says when coord last confirmed a held alert, and no reason it cannot now", async () => {
    const held = { held_since: ago(8), held_reason: "lane_stale" };
    await show({
      alerts: [
        row("d-space", [cpu(held)]),
        row("d-nawa", [cpu({ ...held, grade: "warn" })]),
      ],
    });
    expect(lines()).toEqual([
      "spaceship: CPU last confirmed at its limit at 17:12, coord cannot confirm it now, alert open since 16:53 · no agent has taken it",
      "nawa: CPU was at its limit, last checked at 17:12, coord cannot confirm it now, alert open since 16:53 · no agent has taken it",
    ]);
  });

  it("reads a row coord stopped confirming as held: coord never stamps it", async () => {
    // Coord writes nothing for a row whose every instance is held.
    await show({
      alerts: [
        row("d-space", [cpu()], { last_seen_at: ago(16) }),
        row("d-nawa", [cpu()], { last_seen_at: ago(14) }),
      ],
    });
    expect(lines()[0]).toContain(
      "at its limit at 17:04, coord cannot confirm it now"
    );
    expect(lines()[1]).toContain("CPU at 98 % or more");
  });

  it("judges that age by the server's time, not by a wrong viewer clock", async () => {
    vi.setSystemTime(NOW + 3 * 3_600_000);
    const body = { alerts: [row("d-space", [cpu()])] };
    const text =
      "spaceship: CPU at 98 % or more at coord's 17:19 check, alert open since 16:53 · no agent has taken it";
    const first = await show(body, { nowMs: NOW + 3 * 3_600_000 });
    expect(lines()).toEqual([text]);
    first.unmount();

    // No server time at all: nothing is judged, the check time stands.
    served = null;
    await show(body, { nowMs: NOW + 3 * 3_600_000 });
    expect(lines()).toEqual([text]);
  });

  it("dates the check by the row's last write when coord sent no check time", async () => {
    const detail = (breach: unknown) => ({ breaches: [breach] });
    const noReading = { threshold_permille: 980 };
    await show({
      alerts: [
        row("d-space", [], { detail: detail(cpu()), last_seen_at: ago(3) }),
        row("d-nawa", [], {
          detail: detail(cpu({ grade: "warn", evidence: noReading })),
          last_seen_at: ago(4),
        }),
      ],
    });
    expect(lines()[0]).toContain("98 % or more at coord's 17:17 check, alert");
    expect(lines()[1]).toContain(
      "CPU was at its limit, not steadily now (at coord's 17:16 check), alert"
    );
  });

  it("lists one line per machine, longest open first, dating another day", async () => {
    await show({
      alerts: [
        row("d-space", [cpu({ opened_at: ago(20) })]),
        row("d-nawa-wsl", [cpu({ opened_at: ago(30), grade: "warn" })]),
        row("d-nawa", [cpu({ opened_at: ago(60 * 24) })]),
      ],
    });
    expect(lines()).toHaveLength(2);
    expect(lines()[0]).toMatch(/^nawa: CPU at .* since Dec 31, 17:20 /);
    expect(lines()[1]).toMatch(/^spaceship: /);
  });

  it("renders nothing for other axes, other kinds and resolved rows", async () => {
    const { container } = await show({
      alerts: [
        row("d-space", [cpu({ axis: "s2" }), cpu({ axis: "s10" })]),
        row("d-nawa", [cpu()], { kind: "red_main" }),
        row("d-nawa", [cpu()], { resolved_at: ago(1) }),
      ],
    });
    expect(container.textContent).toBe("");
    expect(container.firstChild).toBeNull();
  });

  it("says unknown for a failed read, an unreadable answer and an unreadable row", async () => {
    answer.mockRejectedValue(new Error("GET /alerts failed: 502 - bad"));
    const { unmount } = render(
      <SustainedCpuLine devices={DEVICES} nowMs={NOW} tenantId={null} />
    );
    expect(screen.getByTestId("sustained-cpu-pending").textContent).toBe(
      "Machines at full CPU: not read yet"
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const text = () => screen.getByTestId("sustained-cpu-unknown").textContent;
    expect(text()).toBe("Machines at full CPU: unknown");
    expect(screen.queryByTestId("sustained-cpu-pending")).toBeNull();
    unmount();

    const second = await show({ error: "schema_pending" });
    expect(text()).toBe("Machines at full CPU: unknown");
    second.unmount();

    await show({ alerts: [row("d-space", "garbled")] });
    expect(text()).toBe("Machines at full CPU: unknown for 1 machine");
  });

  it.each([
    ["a null breach", row("d-space", [null])],
    ["an unknown grade", row("d-space", [cpu({ grade: "meltdown" })])],
    ["no grade", row("d-space", [cpu({ grade: undefined })])],
    [
      "an unreadable last_seen_at",
      row("d-space", [cpu()], { last_seen_at: "soon" }),
    ],
    ["a null row", null],
  ])("counts %s as unknown, never as at the limit or as none", async (_, r) => {
    await show({ alerts: [r] });
    expect(screen.getByTestId("sustained-cpu-unknown").textContent).toBe(
      "Machines at full CPU: unknown for 1 machine"
    );
    expect(lines()).toEqual([]);
  });

  it("says unknown when coord does not know the alert, or cut its answer short", async () => {
    const text = () => screen.getByTestId("sustained-cpu-unknown").textContent;
    const first = await show({
      alerts: [],
      unknown_kinds: ["device_resource_headroom_breach"],
    });
    expect(text()).toBe("Machines at full CPU: unknown");
    first.unmount();

    await show({
      alerts: [row("d-space", [cpu()])],
      unknown_kinds: [],
      next_cursor: "c-2",
    });
    expect(text()).toBe("Machines at full CPU: unknown for some machines");
    expect(lines()).toHaveLength(1);
  });

  it("reads a device bound to two tenants once, in the acting tenant", async () => {
    const inTenant = (tenant_id: string, over: Record<string, unknown>) =>
      row("d-space", [cpu()], {
        detail: { breaches: [cpu()], tenant_id },
        ...over,
      });
    const both = [inTenant("t-1", {}), inTenant("t-2", AGENT)];
    const handling = () => lines().map((l) => l!.split(" · ")[1]);

    const acting = await show({ alerts: both }, { tenantId: "t-1" });
    expect(handling()).toEqual(["no agent has taken it"]);
    acting.unmount();
    // Not knowing the tenant, or having no row in it, drops nobody.
    const unknown = await show({ alerts: both });
    expect(handling()).toEqual(["an agent is on it"]);
    unknown.unmount();
    const other = await show({ alerts: both }, { tenantId: "t-3" });
    expect(handling()).toEqual(["an agent is on it"]);
    other.unmount();
    await show({
      alerts: [inTenant("t-1", {}), inTenant("t-2", { claimed: null })],
    });
    expect(handling()).toEqual(["handling unknown"]);
  });

  it("keeps the last good answer, dated, beside a later failure", async () => {
    await show({ alerts: [row("d-space", [cpu()])] });
    answer.mockRejectedValue(new Error("timeout"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(screen.getByTestId("sustained-cpu-unknown").textContent).toBe(
      "Machines at full CPU: unknown"
    );
    expect(screen.getByTestId("sustained-cpu-last-read").textContent).toBe(
      "At the last good read, 17:20:"
    );
    expect(lines()).toHaveLength(1);
  });

  it("goes on saying what the last good answer said, however long polls fail", async () => {
    const { rerender } = await show({ alerts: [row("d-space", [cpu()])] });
    const said = lines();
    answer.mockRejectedValue(new Error("timeout"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40 * 60_000);
    });
    rerender(
      <SustainedCpuLine
        devices={DEVICES}
        nowMs={NOW + 40 * 60_000}
        tenantId={null}
      />
    );
    expect(lines()).toEqual(said);
    expect(said[0]).toContain("CPU at 98 % or more");
    expect(screen.getByTestId("sustained-cpu-last-read").textContent).toBe(
      "At the last good read, 17:20:"
    );
  });

  it("names a machine the page does not list, and never shows coord's axis", async () => {
    await show([
      row("c79a07d5-7e40-49b4-87fa-554c749f9644", [cpu()]),
      row("d-space", [cpu()]),
    ]);
    expect(lines()[0]).toMatch(/^Machine c79a07d5: /);
    expect(document.body.innerHTML).not.toMatch(/s13/i);
  });
});
