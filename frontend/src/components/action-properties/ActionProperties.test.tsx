import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActionProperties } from "./ActionProperties";
import type { Action } from "./types";

vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ images: [], states: [], workflows: [] }),
}));
vi.mock("@/hooks/useGlobalVariables", () => ({
  useGlobalVariables: () => ({ variables: [] }),
}));

function show(initial: Partial<Action>) {
  let current = { id: "a", type: "CLICK", config: {}, ...initial } as Action;
  function Panel() {
    const [action, setAction] = useState(current);
    current = action;
    return <ActionProperties action={action} onUpdateAction={setAction} />;
  }
  render(<Panel />);
  return {
    field: screen.getByRole("spinbutton", { name: "If this fails, try again" }),
    action: () => current,
  };
}

describe("ActionProperties: the retry count", () => {
  it("is stored where the library reads it", async () => {
    const { field, action } = show({ execution: { timeout: 10 } });
    await userEvent.type(field, "2");
    expect(action().execution).toEqual({ timeout: 10, retryCount: 2 });
  });

  it("shows a count saved in the old place, and moves it when edited", async () => {
    const expectations = { max_retries: 4, is_terminal_on_failure: true };
    const { field, action } = show({ expectations });
    expect(field).toHaveValue(4);

    await userEvent.clear(field);
    expect(field).toHaveValue(null);
    expect(action().execution).toBeUndefined();
    expect(action().expectations).toEqual({ is_terminal_on_failure: true });
  });
});
