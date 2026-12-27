import { describe, expect, it } from "vitest";
import { paletteDisagreements } from "@/components/console/attention";
import {
  CI_VERDICT_ATTENTION_BY_VERDICT,
  CI_VERDICT_PALETTE,
  MAIN_VERDICT_WORDING,
  UNRECOGNISED_VERDICT_WORDING,
  ciVerdictKind,
  ciVerdictRowStatus,
  mainVerdictWording,
  unknownVerdictReason,
} from "./ciVerdictStatus";

describe("ciVerdictStatus", () => {
  it("agrees with its palette: red iff author, amber iff waiting, ✕ iff red", () => {
    expect(
      paletteDisagreements(CI_VERDICT_ATTENTION_BY_VERDICT, CI_VERDICT_PALETTE)
    ).toEqual([]);
  });

  it("paints a red main and a red deploy alike, as the CI dashboard does", () => {
    expect(CI_VERDICT_ATTENTION_BY_VERDICT.red).toBe("author");
    expect(CI_VERDICT_ATTENTION_BY_VERDICT.deploy_red).toBe("author");
    expect(CI_VERDICT_PALETTE.badgeClass.deploy_red).toBe(
      CI_VERDICT_PALETTE.badgeClass.red
    );
    expect(CI_VERDICT_PALETTE.authorGlyphKinds.has("red")).toBe(true);
    expect(CI_VERDICT_PALETTE.authorGlyphKinds.has("deploy_red")).toBe(true);
  });

  it("builds the badge's status from the one wording table", () => {
    expect(ciVerdictRowStatus("vacuously_green")).toEqual({
      kind: "vacuously_green",
      label: "main: no baseline",
      reason: MAIN_VERDICT_WORDING.vacuously_green.reason,
      attention: "waiting",
    });
    // Not "main: deploy red", which would read as "main is red".
    expect(ciVerdictRowStatus("deploy_red").label).toBe("deploy: red");
    expect(ciVerdictRowStatus("red").attention).toBe("author");
    expect(ciVerdictRowStatus("green")).not.toHaveProperty("reason");
    // Never the wire token on screen (R8).
    for (const token of Object.keys(MAIN_VERDICT_WORDING)) {
      const s = ciVerdictRowStatus(token);
      expect(`${s.label} ${s.reason ?? ""}`).not.toContain("_");
    }
  });

  it("paints a token it does not know as unknown, without claiming coord could not read main", () => {
    // Coord DID read main and sent a verdict; only this build lacks the words.
    expect(mainVerdictWording("some_future_token")).toBe(
      UNRECOGNISED_VERDICT_WORDING
    );
    const s = ciVerdictRowStatus("some_future_token");
    expect(s.kind).toBe("unknown");
    expect(s.attention).toBe("waiting");
    expect(s.label).toBe("main: unknown");
    expect(s.reason).toContain("no words for");
    expect(s.reason).not.toContain("could not read");
    expect(mainVerdictWording("toString")).toBe(UNRECOGNISED_VERDICT_WORDING);
    // coord's own `unknown` keeps the could-not-read wording.
    expect(ciVerdictRowStatus("unknown").reason).toContain("could not read");
  });

  it("does not state a land freeze for a red main", () => {
    // A red main is NOT a land freeze: a candidate whose own rebased CI is
    // green can still land (coord `stuck_pr_watcher`), which is what
    // RedMainBanner's red headline says too. Nor does a red clear only with a
    // fix: in coord's proof-pending window it clears when coord re-proves the
    // workflow push-only.
    const reason = MAIN_VERDICT_WORDING.red.reason;
    expect(reason).toContain("PRs read main-red");
    expect(reason).toContain(
      "a candidate lands only if its own rebased CI is green"
    );
    expect(reason).not.toMatch(
      /cannot land|nothing lands|until it is fixed|only a fix|blocked behind|while it is red/i
    );
  });

  it("lets the wording table decide a badge's subject", () => {
    // "main: deploy red" would read as "main is red".
    expect(ciVerdictRowStatus("deploy_red").label).toBe(
      MAIN_VERDICT_WORDING.deploy_red.badge
    );
    expect(ciVerdictRowStatus("red").label).toBe("main: red");
    expect(ciVerdictRowStatus("some_future_token").label).toBe("main: unknown");
    for (const verdict of Object.keys(MAIN_VERDICT_WORDING)) {
      expect(ciVerdictRowStatus(verdict).label).not.toMatch(/main: deploy/);
    }
  });

  it("names every arm coord counts a failure toward main-red by", () => {
    // Coord counts a failure toward main-red unless it can show it is
    // advisory or push-only: a failed required check, any failing workflow
    // when the required set is empty or unreadable, and one whose jobs it
    // cannot read (`JobsUnreadable`) or attribute (`FailureNotAttributable`).
    // A workflow it HAS proven push-only reads `deploy_red`, not `red`.
    const reason = MAIN_VERDICT_WORDING.red.reason;
    expect(reason).toContain("a required check failed");
    expect(reason).toContain(
      "the required set is empty or unreadable and a failing workflow is " +
        "not proven push-only"
    );
    expect(reason).toContain(
      "a failure's jobs cannot be read or pinned to a named job"
    );
  });

  it("says why a verdict shown as unknown is unknown, never null", () => {
    expect(unknownVerdictReason("unknown")).toBe(
      MAIN_VERDICT_WORDING.unknown.reason
    );
    expect(unknownVerdictReason("vacuously_green")).toBe(
      MAIN_VERDICT_WORDING.vacuously_green.reason
    );
    // A token coord DID send: never "could not read", and an inherited key
    // is not a token.
    for (const token of ["some_future_token", "toString", ""]) {
      expect(unknownVerdictReason(token)).toBe(
        UNRECOGNISED_VERDICT_WORDING.reason
      );
      expect(unknownVerdictReason(token)).not.toContain("could not read");
    }
  });

  it("reads a token this build does not know as unknown, never green", () => {
    expect(ciVerdictKind("some_future_token")).toBe("unknown");
    expect(ciVerdictKind("constructor")).toBe("unknown");
    expect(CI_VERDICT_ATTENTION_BY_VERDICT[ciVerdictKind("x")]).toBe("waiting");
    expect(ciVerdictKind("deploy_red")).toBe("deploy_red");
  });
});
