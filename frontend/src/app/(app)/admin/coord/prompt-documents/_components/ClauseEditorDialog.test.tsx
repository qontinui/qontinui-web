import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Clause, ClauseTier } from "../types";
import { ClauseEditorDialog } from "./ClauseEditorDialog";

/** The editor of a clause with this tier; the tier it is then set to. */
async function chooseTier(stored: ClauseTier | null, choice: RegExp) {
  const clause: Clause = {
    clause_id: "ask-before-deleting",
    category: "testing",
    status: "active",
    tier: stored,
    trigger: "when",
    action: "then",
    bounds: "",
    escalate_if: "",
    anti_triggers: [],
    depends_on: [],
    links: [],
    position: 0,
    source: null,
  };
  const onUpdate = vi.fn(async () => true);
  render(
    <ClauseEditorDialog
      open
      onOpenChange={() => {}}
      clause={clause}
      category="testing"
      defaultTier={null}
      existingClauseIds={[clause.clause_id]}
      saving={false}
      onCreate={async () => true}
      onUpdate={onUpdate}
    />
  );
  const user = userEvent.setup();
  await user.click(screen.getByTestId("clause-tier"));
  await user.click(screen.getByRole("option", { name: choice }));
  return { user, onUpdate, save: screen.getByTestId("clause-save") };
}

describe("ClauseEditorDialog tier", () => {
  it("cannot take a tier away, and says so instead of saving nothing", async () => {
    const { save } = await chooseTier("ask-first", /^Inherit/);
    expect(save).toBeDisabled();
    expect(
      screen.getByText(
        "A clause that has a tier cannot go back to “Inherit”. Choose another tier."
      )
    ).toBeVisible();
  });

  it.each([
    ["changes a tier for another one", "ask-first"],
    ["gives a tier to a clause without one", null],
  ] as const)("%s", async (_what, stored) => {
    const { user, save, onUpdate } = await chooseTier(stored, /^proceed$/);
    await user.click(save);
    expect(onUpdate).toHaveBeenCalledWith(
      "ask-before-deleting",
      expect.objectContaining({ tier: "proceed" })
    );
  });

  it("saves a clause that stays without one", async () => {
    const { user, save, onUpdate } = await chooseTier(null, /^Inherit/);
    await user.click(save);
    expect(onUpdate).toHaveBeenCalledWith(
      "ask-before-deleting",
      expect.objectContaining({ tier: null })
    );
  });
});
