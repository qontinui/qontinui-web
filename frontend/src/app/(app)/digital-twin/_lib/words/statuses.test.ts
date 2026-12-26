/**
 * The 13 status words, as a presenting viewer reads them (plan
 * `2026-12-24-digital-twin-presented-wording-and-catalogue-names` D3), and
 * the "Status key" headings they stand under (D4). The words are literals
 * here: this table is what the page promises, not a copy of `presented.ts`.
 */

import { describe, expect, it } from "vitest";
import {
  STATUS_STYLES,
  presentStatus,
  statusStyles,
} from "../status-presentation";
import type { CellStatus } from "../types";
import { presentedWords } from "./presented";
import { STATUS_KEY_GROUPS } from "./status-key";

const TABLE: Readonly<Record<CellStatus, readonly [string, string]>> = {
  implemented: ["Live", "Read live, and the reading covered all of this part."],
  partial: [
    "Live, incomplete",
    "Read live, but the reading did not cover all of this part, or did not say how much it covered.",
  ],
  served: [
    "Live, ungraded",
    "Answered live with a report this page does not score. It says neither that the part is healthy nor that it is broken.",
  ],
  blind: [
    "Sees nothing",
    "It answered, but it sees nothing here now. It may be switched off, not set up, or unable to read its source.",
  ],
  error: [
    "Read failed",
    "The live reading failed, or came back without this part. The failure is shown instead of a made-up result.",
  ],
  "not-served": [
    "No live reading",
    "This page expects a live reading here, but the coordination service does not offer one. Nothing was read.",
  ],
  interactive: [
    "Built, not asked",
    "Built to answer when an operator or an agent asks. This page did not ask, so its state now is not known here.",
  ],
  unprobed: [
    "Built, unchecked",
    "Listed as built by this page's own list. Nothing here checks that live.",
  ],
  planned: ["Planned", "Planned, not built yet."],
  "not-built": [
    "Not built",
    "Known to be missing. Nothing has been built for it yet.",
  ],
  restricted: [
    "Not shared",
    "This reading is not shared with this workspace. The other parts are unaffected.",
  ],
  probing: ["Reading…", "The live reading is being made now."],
  unknown: [
    "UNKNOWN",
    "There is no current reading, so the state is not known. That is not a failure of the part itself.",
  ],
};

const STATUSES = Object.keys(TABLE) as CellStatus[];

describe("the status words while presenting", () => {
  const styles = statusStyles(presentedWords);

  it("covers every status the page has", () => {
    expect(STATUSES).toHaveLength(13);
    expect([...STATUSES].sort()).toEqual(Object.keys(STATUS_STYLES).sort());
  });

  for (const status of STATUSES) {
    it(`words "${status}", and keeps its dot`, () => {
      const [label, meaning] = TABLE[status];
      expect(styles[status].label).toBe(label);
      expect(styles[status].meaning).toBe(meaning);
      expect(styles[status].dot).toBe(STATUS_STYLES[status].dot);
    });
  }

  it("gives no two statuses the same word", () => {
    const labels = STATUSES.map((status) => styles[status].label.toLowerCase());
    expect(new Set(labels).size).toBe(STATUSES.length);
  });

  for (const ask_via of [
    "ask-the-twin",
    "delivery-tab",
    "not-on-this-page",
  ] as const) {
    it(`says the same of a part asked through "${ask_via}"`, () => {
      const [label, meaning] = TABLE.interactive;
      expect(
        presentStatus({ cellStatus: "interactive", ask_via }, presentedWords)
      ).toMatchObject({ label, meaning });
    });
  }
});

describe("the status key's headings", () => {
  it("are these four, in this order", () => {
    expect(STATUS_KEY_GROUPS).toEqual([
      { heading: "Read live", statuses: ["implemented", "partial", "served"] },
      {
        heading: "Should answer, but gives no reading",
        statuses: ["blind", "error", "not-served"],
      },
      {
        heading: "Not known here",
        statuses: [
          "interactive",
          "unprobed",
          "restricted",
          "probing",
          "unknown",
        ],
      },
      { heading: "Not built yet", statuses: ["planned", "not-built"] },
    ]);
  });

  it("hold every status exactly once", () => {
    const placed = STATUS_KEY_GROUPS.flatMap((group) => group.statuses);
    expect([...placed].sort()).toEqual([...STATUSES].sort());
  });
});
