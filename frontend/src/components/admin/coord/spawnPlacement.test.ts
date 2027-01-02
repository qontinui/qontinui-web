/**
 * spawnPlacement — the refusal and placement derivations behind SpawnModal's
 * automatic/pin choice (plan
 * `2026-09-20-runner-selector-drives-a-transport-not-a-target` Phase 5; coord
 * half qontinui-coord#2403). Bodies below are coord's, copied from
 * `agents_spawn.rs` `route_placement` / `drain_refusal_for` and
 * `spawn_authorization.rs` `drain_refusal_response`.
 */

import { describe, expect, it } from "vitest";
import {
  describeSpawnPlacement,
  describeSpawnRefusal,
  extractCoordRefusal,
  parseRequiredCapabilities,
} from "./spawnPlacement";

const DEV = "eb2155ed-4152-4a91-be82-5d4346f717fc";
const pin = { pinned: true, deviceName: "merytshost", deviceId: DEV };
const auto = { pinned: false, deviceName: "", deviceId: "" };

/** The web app's envelope around a `structured_errors=True` proxy refusal:
 *  coord's keys spliced into the top level (`error_handler.py`). */
function envelope(coord: Record<string, unknown>): string {
  return JSON.stringify({
    message: "{'python': 'repr'}",
    timestamp: 1,
    path: "http://x/api/v1/operations/agents/spawn",
    ...coord,
  });
}

describe("parseRequiredCapabilities", () => {
  it("splits on commas and whitespace, trims and de-duplicates", () => {
    expect(parseRequiredCapabilities(" os:linux, docker  os:linux,,")).toEqual([
      "os:linux",
      "docker",
    ]);
  });
  it("is empty for blank input, so the key is omitted", () => {
    expect(parseRequiredCapabilities("  ,  ")).toEqual([]);
  });
});

describe("extractCoordRefusal", () => {
  const coord = { error: "pin_ineligible", reason: "offline" };
  it("reads the spliced top-level envelope", () => {
    expect(extractCoordRefusal(envelope(coord))?.reason).toBe("offline");
  });
  it("reads FastAPI's bare {detail: {...}}", () => {
    expect(extractCoordRefusal(JSON.stringify({ detail: coord }))).toEqual(
      coord
    );
  });
  it("reads the pre-opt-in proxy, which stringified coord's body into message", () => {
    const text = JSON.stringify({
      error: "conflict",
      message: JSON.stringify(coord),
    });
    expect(extractCoordRefusal(text)).toEqual(coord);
  });
  it("returns null for a body that is not JSON", () => {
    expect(extractCoordRefusal("<html>502</html>")).toBeNull();
  });
});

describe("describeSpawnRefusal — pin_ineligible", () => {
  it("names an offline pin and points at automatic placement", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "pin_ineligible",
        device_id: DEV,
        reason: "offline",
        detail: `device ${DEV} has no fresh heartbeat`,
        missing_capabilities: [],
      }),
      pin
    );
    expect(r.kind).toBe("pin_ineligible");
    // R8: hostname in the headline, the raw id on the detail line only.
    expect(r.headline).toBe("merytshost is offline");
    expect(r.headline).not.toContain(DEV);
    expect(r.detail).toContain(`device id ${DEV}`);
    expect(r.detail).toMatch(/no fresh heartbeat/);
    expect(r.remedy).toMatch(/never moved off a computer you chose/);
    expect(r.remedy).toMatch(/“Automatic”/);
    expect(r.offerOverride).toBe(false);
  });

  it("lists the missing capabilities", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "pin_ineligible",
        reason: "missing_capabilities",
        missing_capabilities: ["docker", "os:windows"],
      }),
      pin
    );
    expect(r.headline).toMatch(/does not have docker, os:windows/);
  });

  it("says a CI runner is not an agent host", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({ error: "pin_ineligible", reason: "not_an_agent_host" }),
      pin
    );
    expect(r.headline).toMatch(/only runs tests and takes no sessions/);
  });

  it("passes an unrecognised reason through rather than inventing one", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({ error: "pin_ineligible", reason: "brand_new" }),
      pin
    );
    expect(r.headline).toBe("merytshost cannot take this session");
    expect(r.detail).toMatch(/reason: brand_new/);
  });
});

describe("describeSpawnRefusal — no_eligible_device", () => {
  it("no_capable_device names what nobody advertises", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        missing_capabilities: ["gpu"],
        online_devices: 2,
      }),
      auto
    );
    expect(r.kind).toBe("no_eligible_device");
    expect(r.headline).toBe("No computer that is on has gpu");
    expect(r.remedy).toMatch(/remove the requirement/);
  });

  it("no_capable_device with no requirement says nothing is online", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({ error: "no_eligible_device", outcome: "no_capable_device" }),
      auto
    );
    expect(r.headline).toMatch(/None of your computers that are on/);
  });

  it("no_capable_device without coord's counts keeps the start-a-machine advice", () => {
    // A coord that predates `stale_capable` / `unprobed_online_devices`.
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        missing_capabilities: ["gpu"],
        detail: "coord's own words",
      }),
      auto
    );
    expect(r.detail).toBe("coord's own words");
    expect(r.remedy).toMatch(/Start a computer that has these/);
  });

  it("no_capable_device names online devices that still owe their probes, and does not say to start one", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        missing_capabilities: ["cred:gh"],
        online_devices: 2,
        unprobed_online_devices: 2,
        stale_capable: 0,
        detail: "coord's own words",
      }),
      auto
    );
    expect(r.headline).toBe("No computer that is on has cred:gh");
    expect(r.detail).toBe(
      "coord's own words · 2 computers online have not yet run the credential probes this work needs; retry once they have."
    );
    expect(r.remedy).toBe(
      "Try again once those computers have checked their credentials, or remove the requirement."
    );
    expect(r.remedy).not.toMatch(/Start a computer/i);
  });

  it("no_capable_device with one unprobed device and no named capability keeps the remedy short", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        unprobed_online_devices: 1,
      }),
      auto
    );
    expect(r.detail).toMatch(/^1 computer online has not yet run/);
    expect(r.remedy).toBe(
      "Try again once those computers have checked their credentials."
    );
  });

  it("no_capable_device names capable devices last seen too long ago, and still says to start one", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        missing_capabilities: ["os:windows"],
        stale_capable: 1,
        unprobed_online_devices: 0,
        detail: "coord's own words",
      }),
      auto
    );
    expect(r.detail).toBe(
      "coord's own words · 1 computer able to take this work was last seen too long ago to wait for."
    );
    // Nothing online owes a probe, so a machine genuinely has to come up.
    expect(r.remedy).toMatch(/Start a computer that has these/);
  });

  it("no_capable_device does not tell the operator to wait for probes that cannot supply a gpu", () => {
    // `gpu cred:gh`: coord counts every online box without the probe marker
    // because a cred: token is required, but no probe adds a gpu.
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        missing_capabilities: ["gpu", "cred:gh"],
        online_devices: 2,
        unprobed_online_devices: 2,
        stale_capable: 0,
        detail: "coord's own words",
      }),
      auto
    );
    expect(r.headline).toBe("No computer that is on has gpu, cred:gh");
    expect(r.detail).toBe("coord's own words");
    expect(r.remedy).toBe(
      "Start a computer that has these, or remove the requirement."
    );
  });

  it("no_capable_device with probes owed AND a capable device gone quiet says both remedies", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        missing_capabilities: ["cred:gh"],
        unprobed_online_devices: 1,
        stale_capable: 2,
        detail: "coord's own words",
      }),
      auto
    );
    // One detail segment after coord's words, not "they have. · 2 devices".
    expect(r.detail).toBe(
      "coord's own words · 1 computer online has not yet run the credential probes this work needs; retry once it has. 2 computers able to take this work were last seen too long ago to wait for."
    );
    expect(r.remedy).toBe(
      "Try again once those computers have checked their credentials, or start a computer that has these."
    );
  });

  it("no_capable_device with the credential token listed before the other one still does not wait", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        missing_capabilities: ["cred:gh", "gpu"],
        unprobed_online_devices: 2,
      }),
      auto
    );
    expect(r.detail).toBe("");
    expect(r.remedy).toBe(
      "Start a computer that has these, or remove the requirement."
    );
  });

  it("no_capable_device with probes owed, a quiet capable device and no named capability has no dangling 'that has these'", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        unprobed_online_devices: 1,
        stale_capable: 2,
      }),
      auto
    );
    expect(r.remedy).toBe(
      "Try again once those computers have checked their credentials, or start another of your computers."
    );
    expect(r.remedy).not.toMatch(/that has these/);
  });

  it("no_capable_device reads a count that is not a number as 0", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        unprobed_online_devices: "2",
        stale_capable: null,
      }),
      auto
    );
    expect(r.detail).toBe("");
    expect(r.remedy).toMatch(/Start one of your computers/);
  });

  it("no_capable_device reads a fractional or negative count as 0, never '1.5 devices'", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "no_capable_device",
        unprobed_online_devices: 1.5,
        stale_capable: -2,
      }),
      auto
    );
    expect(r.detail).toBe("");
    expect(r.remedy).toMatch(/Start one of your computers/);
  });

  it("all_capable_drained", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({ error: "no_eligible_device", outcome: "all_capable_drained" }),
      auto
    );
    expect(r.headline).toMatch(/takes no new work now/);
    expect(r.offerOverride).toBe(false);
  });

  it("all_capable_offline says the capable device is offline and to start it", () => {
    for (const [n, said] of [
      [1, /The computer that could take this session is offline/],
      [3, /Every computer that could take this session is offline/],
    ] as const) {
      const r = describeSpawnRefusal(
        409,
        envelope({
          error: "no_eligible_device",
          outcome: "all_capable_offline",
          capable_offline: n,
          detail: "every device that could take this session is offline",
        }),
        auto
      );
      expect(r.kind).toBe("no_eligible_device");
      expect(r.headline).toMatch(said);
      expect(r.remedy).toMatch(/Start that computer/);
      expect(r.detail).toMatch(/is offline/);
      expect(r.offerOverride).toBe(false);
    }
  });

  it("all_capable_role_closed says a role, not a drain, is in the way", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "all_capable_role_closed",
        capable_devices: 1,
      }),
      auto
    );
    expect(r.kind).toBe("no_eligible_device");
    expect(r.headline).toMatch(/has a role that takes no sessions/);
    expect(r.remedy).toMatch(/workhorse/);
    expect(r.offerOverride).toBe(false);
  });

  it("a NAMED device whose role takes no sessions says so, with no override", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "role_closes_agent_lane",
        device_id: DEV,
        reason: "role_closes_agent_lane",
        detail: "device's dispatch role (bench / ci_node) takes no runner work",
      }),
      pin
    );
    expect(r.kind).toBe("pin_ineligible");
    expect(r.headline).toBe("merytshost has a role that takes no sessions");
    expect(r.detail).toContain(`device id ${DEV}`);
    expect(r.remedy).toMatch(/workhorse/);
    expect(r.offerOverride).toBe(false);
  });

  it("an outcome this build does not know is shown verbatim, not guessed at", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "all_capable_teleported",
        detail: "d",
      }),
      auto
    );
    expect(r.kind).toBe("no_eligible_device");
    expect(r.headline).toBe("No computer was found for this session");
    expect(r.detail).toBe("outcome: all_capable_teleported · d");
  });

  it("all_capable_at_capacity says a pin is never refused for capacity", () => {
    const r = describeSpawnRefusal(
      409,
      envelope({
        error: "no_eligible_device",
        outcome: "all_capable_at_capacity",
      }),
      auto
    );
    expect(r.headline).toMatch(/is full/);
    // Plain words for the setting, not the column name (R8).
    expect(r.remedy).not.toMatch(/max_concurrent_agents/);
    expect(r.remedy).toMatch(/session limit/);
    expect(r.remedy).toMatch(/never refused for being full/);
  });
});

describe("describeSpawnRefusal — drains", () => {
  const drained = {
    error: "device_drained",
    device_id: DEV,
    until: "2026-09-24T00:00:00Z",
    reason: "rebuild",
    drained_by: "ops@example.com",
    hint: "…",
  };

  it("offers the override for a drained device the operator NAMED", () => {
    const r = describeSpawnRefusal(409, envelope(drained), pin);
    expect(r.kind).toBe("device_drained");
    expect(r.headline).toBe("merytshost takes no new work now");
    expect(r.detail).toContain(`device id ${DEV}`);
    expect(r.detail).toMatch(/reason: rebuild/);
    expect(r.detail).toMatch(/drained by ops@example.com/);
    expect(r.offerOverride).toBe(true);
  });

  it("does NOT offer the override when coord placed the session", () => {
    const r = describeSpawnRefusal(409, envelope(drained), auto);
    expect(r.offerOverride).toBe(false);
    expect(r.remedy).toMatch(/Try again/);
  });

  it("drain_unreadable fails closed and is never overridable", () => {
    for (const ctx of [pin, auto]) {
      const r = describeSpawnRefusal(
        409,
        envelope({
          error: "drain_unreadable",
          hint: "Check GET /coord/fleet/drain.",
        }),
        ctx
      );
      expect(r.kind).toBe("drain_unreadable");
      expect(r.headline).toMatch(
        /Which computers take new work could not be read/
      );
      expect(r.remedy).toMatch(/Try again/);
      expect(r.offerOverride).toBe(false);
    }
  });
});

describe("describeSpawnRefusal — the rest", () => {
  it("reads a pre-#2403 coord's 422 for a missing target as 'not supported yet'", () => {
    const r = describeSpawnRefusal(
      422,
      "Failed to deserialize the JSON body into the target type: missing field `target_device_id`",
      auto
    );
    expect(r.kind).toBe("automatic_unsupported");
    expect(r.remedy).toMatch(/Choose a computer/);
  });

  it("does not claim that nothing started when a server error names no reason", () => {
    for (const status of [500, 520, 524]) {
      const r = describeSpawnRefusal(status, "upstream broke", pin);
      expect(r.kind).toBe("outcome_unknown");
      expect(r.detail).toBe("upstream broke");
    }
    const wrapped = describeSpawnRefusal(
      500,
      envelope({ error: "INTERNAL_SERVER_ERROR", message: "upstream broke" }),
      pin
    );
    expect(wrapped.kind).toBe("outcome_unknown");
    expect(wrapped.detail).toBe("upstream broke");
    expect(
      describeSpawnRefusal(500, envelope({ error: "db_down" }), pin).kind
    ).toBe("other");
  });

  it("falls back to the status and coord's code for anything else", () => {
    const r = describeSpawnRefusal(
      400,
      envelope({ error: "invalid_body", detail: "bad repos" }),
      pin
    );
    expect(r.kind).toBe("other");
    expect(r.headline).toBe("The session was not started (HTTP 400)");
    expect(r.detail).toBe("coord error: invalid_body · bad repos");
  });
});

describe("describeSpawnPlacement", () => {
  const label = (id: string) => `host (${id})`;
  it("says coord placed it", () => {
    const r = describeSpawnPlacement(
      { target_device_id: DEV, placed_by: "coord" },
      label
    );
    expect(r.placedBy).toBe("coord");
    expect(r.text).toBe(`on host (${DEV}), picked automatically`);
  });
  it("says it went to your pin", () => {
    const r = describeSpawnPlacement(
      { target_device_id: DEV, placed_by: "pin" },
      label
    );
    expect(r.placedBy).toBe("pin");
    expect(r.text).toMatch(/the computer you chose/);
  });
  it("reports an absent placed_by as not reported, never guessed", () => {
    const r = describeSpawnPlacement({ target_device_id: DEV }, label);
    expect(r.placedBy).toBeNull();
    expect(r.text).toMatch(/who picked it was not reported/);
  });
});

describe("describeSpawnRefusal — coord never answered", () => {
  it("a 502 is 'did not reach coord', not a refusal", () => {
    const r = describeSpawnRefusal(
      502,
      JSON.stringify({
        // The envelope the app stamps on the proxy's own 502.
        error: "BAD_GATEWAY",
        message: "coord is not reachable",
      }),
      auto
    );
    expect(r.kind).toBe("unreachable");
    expect(r.headline).toBe("The request did not get through");
    expect(r.detail).toBe("coord is not reachable");
  });
  it("a 504 warns the spawn may have landed", () => {
    const r = describeSpawnRefusal(504, "timeout waiting for coord", pin);
    expect(r.kind).toBe("outcome_unknown");
    expect(r.headline).toMatch(/may or may not have landed/);
    expect(r.remedy).toMatch(/Check the sessions list/);
  });
  it("a 502/503 that carries a coord error code shows coord's error, not 'did not reach coord'", () => {
    for (const status of [502, 503]) {
      const r = describeSpawnRefusal(
        status,
        envelope({ error: "upstream_nats_down", detail: "nats is down" }),
        auto
      );
      expect(r.kind).toBe("other");
      expect(r.headline).not.toMatch(/did not get through/);
      expect(r.detail).toContain("coord error: upstream_nats_down");
      expect(r.detail).toContain("nats is down");
    }
  });
  it("a 503 with no coord code is 'did not reach coord'", () => {
    const r = describeSpawnRefusal(
      503,
      JSON.stringify({ error: "SERVICE_UNAVAILABLE", message: "busy" }),
      auto
    );
    expect(r.kind).toBe("unreachable");
  });
});

describe("describeSpawnPlacement — capabilities vs an older coord", () => {
  const label = (id: string) => `host (${id})`;
  it("says plainly the capabilities were NOT checked when placed_by is absent", () => {
    const r = describeSpawnPlacement({ target_device_id: DEV }, label, true);
    expect(r.capabilitiesUnchecked).toBe(true);
    expect(r.text).toMatch(/must have was NOT checked/);
  });
  it("says nothing about capabilities when none were sent", () => {
    const r = describeSpawnPlacement({ target_device_id: DEV }, label, false);
    expect(r.capabilitiesUnchecked).toBe(false);
    expect(r.text).not.toMatch(/NOT checked/);
  });
  it("a placed_by answer means they were checked", () => {
    const r = describeSpawnPlacement(
      { target_device_id: DEV, placed_by: "pin" },
      label,
      true
    );
    expect(r.capabilitiesUnchecked).toBe(false);
  });
});
