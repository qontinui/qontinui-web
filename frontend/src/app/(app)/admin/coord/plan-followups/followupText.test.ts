/** The readable first line, and the instructions a session is started with. */

import { describe, expect, it } from "vitest";
import type { OpenFollowup } from "./followupStatus";
import { daysText, followupInstructions, followupTitle } from "./followupText";

describe("followupTitle", () => {
  it.each([
    [
      "drops a file reference in brackets and stops at the first sentence",
      "Composed children cannot be resumed (state/checkpoint.rs:218-235) at all. Each one re-runs.",
      "Composed children cannot be resumed at all",
    ],
    [
      "drops a leading phase label and file",
      "P5 web: src/lib/api-client.ts: the two uploaders send no `Authorization` header. More text.",
      "The two uploaders send no Authorization header",
    ],
    [
      "shortens a path to its file name, where the file is the subject",
      "phases/verification.rs:178 is blind to the stage it runs in",
      "verification.rs is blind to the stage it runs in",
    ],
    [
      "stops at a dash or a semicolon",
      "coord.alerts has no retention of any kind -- 1,474,452 rows measured",
      "coord.alerts has no retention of any kind",
    ],
    [
      "does not take an abbreviation for the end of a sentence",
      "Some readers, e.g. the sweep, still use the old name. Rename it.",
      "Some readers, e.g. the sweep, still use the old name",
    ],
    [
      "keeps ordinary words in brackets",
      "The list (and its counts) is stale after a write",
      "The list (and its counts) is stale after a write",
    ],
  ])("%s", (_name, note, title) => {
    expect(followupTitle(note)).toBe(title);
  });

  it("falls back to the note when nothing readable is left", () => {
    expect(followupTitle("(src/a.ts:1)")).toBe("(src/a.ts:1)");
  });
});

describe("daysText", () => {
  it("names the unit, and keeps an unknown age unknown", () => {
    expect(daysText(0.4)).toBe("today");
    expect(daysText(1.9)).toBe("1 day");
    expect(daysText(133)).toBe("133 days");
    expect(daysText(undefined)).toBeNull();
  });
});

describe("followupInstructions", () => {
  const followup: OpenFollowup = {
    edge_id: "e1",
    from_id: "a1",
    from_kind: "plan",
    from_slug: "2026-09-20-a-plan",
    from_title: "A plan",
    note: "The whole note. Both sentences.",
    created_at: "2026-09-20T00:00:00Z",
    state: "open",
    anchors: [{ repo: "acme/widgets", path: "src/a.ts", line_start: 17 }],
  };

  it("carries the whole note, its plan and files, and how to record each outcome", () => {
    const text = followupInstructions(followup);
    expect(text).toContain("The whole note. Both sentences.");
    expect(text).toContain("A plan (2026-09-20-a-plan)");
    expect(text).toContain("- acme/widgets:src/a.ts:17");
    expect(text).toContain("/api/v1/plan-library/edges/e1/resolution");
    for (const outcome of ["fixing", "already_fixed", "dismissed"]) {
      expect(text).toContain(`"resolution": "${outcome}"`);
    }
  });

  it("asks for the pull request to be finished, or the follow-up put back, when one is open", () => {
    const text = followupInstructions({
      ...followup,
      state: "fixing",
      resolution_pr: "acme/widgets#12",
    });
    expect(text).toContain("acme/widgets#12 is meant to fix it");
    expect(text).toContain('"resolution": "open"');
    // The store refuses these from a follow-up that is being fixed.
    expect(text).not.toContain('"dismissed"');
  });
});
