/**
 * What the `/runners` list decides from served state: the order, the tally,
 * which rows are leftovers, and each row's reason and next step.
 */

import { describe, expect, it } from "vitest";
import { paletteDisagreements } from "@/components/console/attention";
import type { CoordCredentialPosture } from "@/components/operations/coordCredentialStatus";
import type { DeviceCredentialOverviewRow } from "@/lib/api/device_credentials";
import type { RegisteredDevice } from "@/types/runner";
import {
  buildDeviceEntries,
  erroredReason,
  isLeftover,
  nextStep,
  orderDevices,
  rowAttention,
  type DeviceEntry,
} from "./deviceAttention";
import {
  DEVICE_ATTENTION_BY_STATUS,
  DEVICE_STATUS_KINDS,
  DEVICE_STATUS_PALETTE,
  tallyDevices,
} from "./registeredDeviceStatus";
import { credentialView, type DevicePosture } from "./deviceCredentialPosture";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function device(
  id: string,
  over: Partial<RegisteredDevice> = {}
): RegisteredDevice {
  return {
    id,
    userId: "u",
    name: id,
    hostname: `${id}.local`,
    port: 9876,
    capabilities: [],
    derivedStatus: "healthy",
    lastHeartbeat: ago(HOUR),
    wsConnected: true,
    createdAt: ago(30 * DAY),
    instances: [],
    tenant_bindings: null,
    ...over,
  } as RegisteredDevice;
}

const offline = (id: string, over: Partial<RegisteredDevice> = {}) =>
  device(id, { derivedStatus: "offline", wsConnected: false, ...over });

function posture(kind: CoordCredentialPosture): DevicePosture {
  return {
    credential: { kind, label: kind, attention: "none", measured: true },
    lastObserved: null,
    source: "reported",
  };
}

function overview(
  over: Partial<DeviceCredentialOverviewRow> = {},
  expiresInMs = 50 * DAY
): DeviceCredentialOverviewRow {
  return {
    device_id: "d",
    hostname: null,
    machine_key: {
      present: true,
      expires_at: new Date(NOW + expiresInMs).toISOString(),
      revoked_at: null,
    },
    credential_revoked_at: null,
    pending_redeem: null,
    ...over,
  };
}

interface Facts {
  posture?: Record<string, CoordCredentialPosture>;
  overview?: Record<string, DeviceCredentialOverviewRow>;
  /** An authorization for every device is waiting for its runner. */
  pending?: boolean;
}

const entriesOf = (devices: RegisteredDevice[], facts: Facts = {}) =>
  buildDeviceEntries(
    devices,
    (d) => posture(facts.posture?.[d.id] ?? "live"),
    (d, p) =>
      credentialView(
        p,
        facts.overview?.[d.id],
        "ok",
        facts.pending
          ? {
              expires_at: new Date(NOW + HOUR).toISOString(),
              overview: facts.overview?.[d.id],
              kind: p.credential.kind,
            }
          : null,
        NOW
      ),
    NOW
  );
const only = (d: RegisteredDevice, facts?: Facts): DeviceEntry =>
  entriesOf([d], facts)[0]!;
const ids = (entries: DeviceEntry[]) => entries.map((e) => e.device.id);

describe("orderDevices", () => {
  it("puts every group in attention order, whatever order it was served in", () => {
    const devices = [
      offline("never", { lastHeartbeat: null }),
      device("healthy"),
      device("starting", { derivedStatus: "starting" }),
      device("mystery", { derivedStatus: "unknown" }),
      offline("offline-old", { lastHeartbeat: ago(9 * DAY) }),
      offline("offline-new", { lastHeartbeat: ago(2 * HOUR) }),
      device("needs-key"),
      device("degraded", { derivedStatus: "degraded" }),
      device("errored", { derivedStatus: "errored" }),
    ];
    const facts: Facts = { posture: { "needs-key": "expired" } };
    const want = [
      "errored",
      "degraded",
      "needs-key",
      "offline-new",
      "offline-old",
      "mystery",
      "starting",
      "healthy",
      "never",
    ];
    expect(ids(orderDevices(entriesOf(devices, facts)))).toEqual(want);
    expect(ids(orderDevices(entriesOf([...devices].reverse(), facts)))).toEqual(
      want
    );
  });

  it("counts a revoked, expired or soon-to-expire key as credential attention", () => {
    const devices = ["a-fine", "b-soon", "c-expired", "d-revoked"].map((id) =>
      device(id)
    );
    const entries = entriesOf(devices, {
      overview: {
        "a-fine": overview(),
        "b-soon": overview({}, 6 * DAY),
        "c-expired": overview({}, -DAY),
        "d-revoked": overview({ credential_revoked_at: ago(HOUR) }),
      },
    });
    expect(ids(orderDevices(entries))).toEqual([
      "b-soon",
      "c-expired",
      "d-revoked",
      "a-fine",
    ]);
  });

  it("does not raise a device whose key state was never read", () => {
    const entries = entriesOf([device("b"), device("a")]);
    expect(entries.map((e) => e.view.warning)).toEqual([null, null]);
    expect(ids(orderDevices(entries))).toEqual(["a", "b"]);
  });

  it("sorts a device registered today with Offline, not with Never seen", () => {
    const entries = entriesOf([
      offline("old", { lastHeartbeat: null }),
      device("healthy"),
      offline("new", { lastHeartbeat: null, createdAt: ago(HOUR) }),
      offline("undated", { lastHeartbeat: null, createdAt: "" }),
    ]);
    expect(ids(orderDevices(entries))).toEqual([
      "new",
      "undated",
      "healthy",
      "old",
    ]);
    expect(ids(entries.filter(isLeftover))).toEqual(["old"]);
  });
});

describe("older registrations", () => {
  const newer = device("newer", { hostname: "Box", createdAt: ago(DAY) });
  const isOlder = (d: RegisteredDevice, against: RegisteredDevice[]) =>
    entriesOf([d, ...against])[0]!.olderRegistration;

  it("marks an offline row whose host a newer reachable row also has", () => {
    const older = offline("older", { hostname: "box" });
    expect(isOlder(older, [newer])).toBe(true);
    expect(ids(orderDevices(entriesOf([older, newer])))).toEqual([
      "newer",
      "older",
    ]);
  });

  it("keeps one registered today out of the group that can be bulk-removed", () => {
    const today = offline("today", {
      hostname: "box",
      lastHeartbeat: null,
      createdAt: ago(5 * HOUR),
    });
    const entry = entriesOf([
      today,
      device("newest", { hostname: "box", createdAt: ago(HOUR) }),
    ])[0]!;
    expect(entry.olderRegistration).toBe(true);
    expect(isLeftover(entry)).toBe(false);
  });

  it.each([
    ["is reachable itself", device("x", { hostname: "box" }), [newer]],
    [
      "errored",
      device("x", { hostname: "box", derivedStatus: "errored" }),
      [newer],
    ],
    [
      "is the newer one",
      offline("x", { hostname: "box", createdAt: ago(HOUR) }),
      [newer],
    ],
    [
      "has only an offline twin",
      offline("x", { hostname: "box" }),
      [offline("y", { hostname: "box", createdAt: ago(DAY) })],
    ],
    [
      "has no hostname",
      offline("x", { hostname: null }),
      [device("y", { hostname: null, createdAt: ago(DAY) })],
    ],
  ])("does not mark a row that %s", (_why, row, others) => {
    expect(isOlder(row, others)).toBe(false);
  });
});

describe("tallyDevices", () => {
  it("partitions the devices: every one is counted once", () => {
    const devices = [
      device("1"),
      device("2", { derivedStatus: "errored" }),
      device("3", { derivedStatus: "degraded" }),
      device("4", { derivedStatus: "starting" }),
      device("5", { derivedStatus: "unknown" }),
      device("6", { derivedStatus: "a-status-from-later" as never }),
      offline("7"),
      offline("8", { lastHeartbeat: null }),
      offline("9", { lastHeartbeat: null }),
    ];
    const tally = tallyDevices(devices);
    expect(tally).toEqual({
      errored: 1,
      degraded: 1,
      offline: 1,
      never_seen: 2,
      starting: 1,
      healthy: 1,
      unknown: 2,
    });
    expect(Object.values(tally).reduce((a, b) => a + b, 0)).toBe(
      devices.length
    );
  });
});

describe("duplicate names", () => {
  it("flags every row whose name is shared, ignoring case and spaces", () => {
    const entries = entriesOf([
      device("1", { name: "spaceship" }),
      device("2", { name: " Spaceship" }),
      device("3", { name: "msi" }),
    ]);
    expect(entries.map((e) => e.duplicateName)).toEqual([true, true, false]);
  });
});

describe("the reason and the next step", () => {
  const step = nextStep;
  const errored = (over: Partial<RegisteredDevice>) =>
    only(
      device("box", { derivedStatus: "errored", wsConnected: false, ...over })
    );
  const uiError = { kind: "render", message: "boom", reportedAt: ago(HOUR) };
  const recentCrash = {
    filePath: "f",
    panicLocation: "l",
    panicMessage: "index out of bounds",
    reportedAt: ago(DAY),
    thread: "main",
  };

  it("shows the served error, then the crash, and says when it has neither", () => {
    expect(erroredReason(errored({ uiError, recentCrash }))).toEqual({
      text: "boom",
      at: uiError.reportedAt,
    });
    expect(erroredReason(errored({ recentCrash }))).toEqual({
      text: "crashed: index out of bounds",
      at: recentCrash.reportedAt,
    });
    expect(erroredReason(errored({}))).toEqual({
      text: "reason unknown",
      at: null,
    });
    expect(erroredReason(only(offline("box", { uiError })))).toBeNull();
  });

  it("names a step only where served state supports one", () => {
    expect(step(errored({ uiError }))?.text).toBe(
      "needs you: Restart the Qontinui Runner on box.local"
    );
    expect(step(errored({}))?.kind).toBe("unknown");
    expect(step(only(offline("box")))?.text).toBe(
      "needs you: Start the Qontinui Runner on box.local"
    );
    expect(step(only(device("box", { derivedStatus: "unknown" })))?.kind).toBe(
      "unknown"
    );
    expect(
      step(
        only(device("box", { derivedStatus: "degraded", wsConnected: false }))
      )?.text
    ).toBe("reconnects by itself");
    expect(step(only(device("box")))).toBeNull();
  });

  it("asks for Authenticate until an authorization is waiting", () => {
    const entry = only(device("box"), { posture: { box: "unrefreshable" } });
    expect(step(entry)?.text).toBe("needs you: Authenticate this runner");
    expect(rowAttention(entry, step(entry))).toBe("author");
    const waiting = only(device("box"), {
      posture: { box: "unrefreshable" },
      pending: true,
    });
    expect(step(waiting)?.kind).toBe("self");
    expect(rowAttention(waiting, step(waiting))).toBe("none");
  });

  it("does not say a connected runner reconnects while its credential works", () => {
    const facts = { overview: { box: overview({}, -DAY) } };
    expect(step(only(device("box"), facts))?.text).toBe(
      "needs you: Authenticate this runner"
    );
    expect(step(only(device("box"), { ...facts, pending: true }))).toBeNull();
  });

  it("does not ask for Authenticate when the posture is only unread", () => {
    const entry = only(device("box"), { posture: { box: "unknown" } });
    expect(entry.view.needsAuthentication).toBe(false);
    expect(step(entry)).toBeNull();
  });
});

describe("the status palette", () => {
  it("is red exactly where someone must act", () => {
    expect(
      paletteDisagreements(DEVICE_ATTENTION_BY_STATUS, DEVICE_STATUS_PALETTE)
    ).toEqual([]);
    expect(Object.keys(DEVICE_ATTENTION_BY_STATUS).sort()).toEqual(
      [...DEVICE_STATUS_KINDS].sort()
    );
  });
});
