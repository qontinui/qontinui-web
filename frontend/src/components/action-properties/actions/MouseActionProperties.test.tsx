import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MouseButtonProperties } from "./MouseActionProperties";
import type { Action } from "../types";

function show(config: Record<string, unknown>) {
  const updateConfig = vi.fn();
  render(
    <MouseButtonProperties
      action={{ id: "a", type: "MOUSE_DOWN", config } as Action}
      updateConfig={updateConfig}
      images={[]}
      states={[]}
      processes={[]}
    />
  );
  return { updateConfig, button: screen.getAllByRole("combobox")[0]! };
}

describe("MouseButtonProperties", () => {
  it("shows the button that the library reads", () => {
    expect(show({ mouseButton: "RIGHT" }).button).toHaveTextContent("Right");
  });

  it("shows a button saved in the old place and moves it when edited", async () => {
    const { button, updateConfig } = show({ button: "middle" });
    expect(button).toHaveTextContent("Middle");

    await userEvent.click(button);
    await userEvent.click(screen.getByRole("option", { name: "Right" }));

    expect(updateConfig).toHaveBeenCalledWith("mouseButton", "RIGHT", {
      button: undefined,
    });
  });
});
