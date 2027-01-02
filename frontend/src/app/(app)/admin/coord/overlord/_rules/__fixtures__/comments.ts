/** Made-up comments of the operator. For tests only. */

import type { Clause } from "../../../prompt-documents/types";
import { sessionId } from "../../__fixtures__/activity";
import { clause, RESTART_LEFT } from "./documents";
import { entryOf, type Entry } from "../_lib/ruleModel";

/** A comment in force, said on `date`; its id is its title. */
export function comment(
  id: string,
  date: string,
  fields: Partial<Clause> = {}
): Entry {
  return entryOf(
    clause(id, {
      category: "overlord-examples",
      bounds: `The operator, ${date}: "about ${id}"`,
      links: ["kind:general", `operator ${date}`],
      ...fields,
    })
  );
}

/** An agent wrote it down, and nothing shows that you said it. */
export const NOT_YOURS = comment("no-push-on-a-friday", "2027-01-01", {
  status: "proposed",
  trigger: "Nothing is pushed on a Friday\nIt pushed a branch on a Friday.",
  action: "It waits until Monday.",
  bounds: 'The operator: "no pushes on Fridays"',
  links: [
    "kind:behaviour",
    "agent 2027-01-01",
    "finding 1b2c3d4e-0000-4000-8000-000000000001",
  ],
});

/** No rule was made of it yet. */
export const RED_TESTS = comment("red-tests-are-work-left", "2027-01-02", {
  trigger: "Red tests are work left\nTwo tests failed, and it said “finished”.",
  action: "The right answer was “work left”.",
  bounds: 'The operator, 2027-01-02: "red is never done"',
  links: ["kind:work-left", "operator 2027-01-02", `session ${sessionId(3)}`],
});

/** It belongs to the rule `finished-only-with-proof`. */
export const RESTART = entryOf(RESTART_LEFT);

/** It says what happened, and not what you said. */
export const NO_WORDS = comment("waited-for-nobody", "2026-11-28", {
  trigger: "It waited for a helper that had ended",
  action: "It looks whether the helper still runs.",
  bounds: "",
  links: ["kind:behaviour", "agent 2026-11-28"],
});

export const DELETED = comment("close-tabs-at-night", "2026-10-15", {
  status: "retired",
  trigger: "It closes every tab at night",
  action: "It closes every tab at night",
  bounds: [
    'The operator, 2026-10-15: "close them all at night"',
    "Changed 2026-12-20 by the operator: some work runs at night",
  ].join("\n"),
});

/** In no order that the page could show by accident. */
export const COMMENTS = [RESTART, DELETED, NOT_YOURS, NO_WORDS, RED_TESTS];
