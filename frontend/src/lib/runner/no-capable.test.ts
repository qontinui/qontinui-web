/**
 * The shared words for coord's `no_capable_device` counts (`stale_capable`,
 * `unprobed_online_devices`). Every singular/plural branch is asserted, because
 * the sentence agrees in number three times, and so is the one rule that
 * decides whether waiting for credential probes can help at all.
 */

import { describe, expect, it } from "vitest";
import { noCapableCountNotes, probesMayHelp, wireCount } from "./no-capable";

const none = { missing: [], staleCapable: 0, unprobedOnlineDevices: 0 };

describe("wireCount", () => {
  it("passes a whole number above 0", () => {
    expect(wireCount(1)).toBe(1);
    expect(wireCount(12)).toBe(12);
  });

  it("reads anything that is not a count as 0", () => {
    for (const v of [undefined, null, "2", 0, -1, 1.5, NaN, Infinity, {}, []]) {
      expect(wireCount(v)).toBe(0);
    }
  });
});

describe("probesMayHelp", () => {
  it("is false when no online runner owes a probe", () => {
    expect(probesMayHelp({ ...none, missing: ["cred:gh"] })).toBe(false);
  });

  it("is true when every missing token is a credential token", () => {
    expect(
      probesMayHelp({
        missing: ["cred:gh", "cred:aws-ssm:eu-central-1"],
        unprobedOnlineDevices: 2,
      })
    ).toBe(true);
  });

  it("is true when nothing is missing outright (every token is held somewhere)", () => {
    expect(probesMayHelp({ missing: [], unprobedOnlineDevices: 1 })).toBe(true);
  });

  it("is false when a token a probe cannot supply is missing too", () => {
    // A probe can add `cred:gh` and nothing else: no probe supplies a gpu.
    expect(
      probesMayHelp({ missing: ["gpu", "cred:gh"], unprobedOnlineDevices: 2 })
    ).toBe(false);
    // Whichever position the non-credential token is in.
    expect(
      probesMayHelp({ missing: ["cred:gh", "gpu"], unprobedOnlineDevices: 2 })
    ).toBe(false);
    expect(
      probesMayHelp({ missing: ["os:windows"], unprobedOnlineDevices: 1 })
    ).toBe(false);
  });
});

describe("noCapableCountNotes", () => {
  it("says nothing when both counts are 0 (a coord that predates them)", () => {
    expect(noCapableCountNotes(none)).toEqual([]);
  });

  it("names one online runner that still owes its probes", () => {
    expect(noCapableCountNotes({ ...none, unprobedOnlineDevices: 1 })).toEqual([
      "1 runner online has not yet run the credential probes this work needs; retry once it has.",
    ]);
  });

  it("names several online runners that still owe their probes", () => {
    expect(noCapableCountNotes({ ...none, unprobedOnlineDevices: 3 })).toEqual([
      "3 runners online have not yet run the credential probes this work needs; retry once they have.",
    ]);
  });

  it("names one capable runner last seen too long ago", () => {
    expect(noCapableCountNotes({ ...none, staleCapable: 1 })).toEqual([
      "1 runner able to take this work was last seen too long ago to wait for.",
    ]);
  });

  it("names several capable runners last seen too long ago", () => {
    expect(noCapableCountNotes({ ...none, staleCapable: 2 })).toEqual([
      "2 runners able to take this work were last seen too long ago to wait for.",
    ]);
  });

  it("gives the probes first, then the stale runners", () => {
    const notes = noCapableCountNotes({
      missing: ["cred:gh"],
      staleCapable: 2,
      unprobedOnlineDevices: 1,
    });
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/not yet run the credential probes/);
    expect(notes[1]).toMatch(/last seen too long ago/);
  });

  it("does not tell the reader to wait for probes that cannot supply what is missing", () => {
    expect(
      noCapableCountNotes({
        missing: ["gpu", "cred:gh"],
        staleCapable: 0,
        unprobedOnlineDevices: 2,
      })
    ).toEqual([]);
  });

  it("still names the stale runners when the probes cannot help", () => {
    expect(
      noCapableCountNotes({
        missing: ["gpu"],
        staleCapable: 1,
        unprobedOnlineDevices: 2,
      })
    ).toEqual([
      "1 runner able to take this work was last seen too long ago to wait for.",
    ]);
  });

  it("uses the surface's own noun", () => {
    expect(
      noCapableCountNotes(
        { missing: [], staleCapable: 2, unprobedOnlineDevices: 1 },
        "device"
      )
    ).toEqual([
      "1 device online has not yet run the credential probes this work needs; retry once it has.",
      "2 devices able to take this work were last seen too long ago to wait for.",
    ]);
  });
});
