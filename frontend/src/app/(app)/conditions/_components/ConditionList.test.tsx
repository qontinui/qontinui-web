/**
 * ConditionList offers no ingested group as a move target (plan
 * `2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
 * Phase 14): coord refuses a move into one with 409 `group_is_ingested`.
 */

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConditionList } from "./ConditionList";
import type { ConditionGroup } from "../types";

const base = {
  target_url: "https://example.com",
  enabled: true,
  condition_count: 1,
};
const GROUPS: ConditionGroup[] = [
  { ...base, group_id: "g1", name: "Menu", kind: "judged" },
  { ...base, group_id: "g2", name: "Checkout", kind: "judged" },
  {
    ...base,
    group_id: "g3",
    name: "Shop acceptance",
    kind: "ingested-spec",
    ingested: true,
    ingest_source: { repo: "r", grammar: "uib-spec-ci-v1" },
  },
];

describe("ConditionList move targets", () => {
  it("lists judged groups and never an ingested one", async () => {
    render(
      <ConditionList
        groupId="g1"
        conditions={[
          {
            condition_id: "c1",
            group_id: "g1",
            text: "No item twice",
            position: 0,
            enabled: true,
          },
        ]}
        allGroups={GROUPS}
        saving={false}
        onAdd={async () => null}
        onUpdate={async () => true}
        onDelete={async () => true}
        onReorder={async () => true}
        loadHistory={async () => null}
      />
    );
    await userEvent.click(screen.getByLabelText("Move to another group"));
    // The control: the other judged group is offered.
    expect(
      await screen.findByRole("option", { name: "Checkout" })
    ).toBeTruthy();
    expect(
      screen.queryByRole("option", { name: "Shop acceptance" })
    ).toBeNull();
  });
});
