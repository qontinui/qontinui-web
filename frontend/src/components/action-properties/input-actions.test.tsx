import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActionProperties } from "./ActionProperties";
import { getDefaultConfig } from "@/lib/action-schema/default-configs";
import type { Action } from "./types";

vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ images: [], states: [], workflows: [] }),
}));
vi.mock("@/hooks/useGlobalVariables", () => ({
  useGlobalVariables: () => ({ variables: [] }),
}));
vi.mock("@/components/image-selector", () => ({
  ImageSelector: (props: {
    selectedImage?: string | null;
    onSelectImage?: (id: string) => void;
    placeholder?: string;
  }) => (
    <button
      title={props.placeholder}
      onClick={() => props.onSelectImage?.("new")}
    >
      image: {props.selectedImage ?? "none"}
    </button>
  ),
}));

function show(type: Action["type"], config: object) {
  let current = { id: "a", type, config } as Action;
  function Panel() {
    const [action, setAction] = useState(current);
    current = action;
    return <ActionProperties action={action} onUpdateAction={setAction} />;
  }
  render(<Panel />);
  // As a saved project holds it: without the fields that are undefined
  return () => JSON.parse(JSON.stringify(current.config));
}

async function choose(field: string, option: string) {
  await userEvent.click(screen.getByRole("combobox", { name: field }));
  await userEvent.click(screen.getByRole("option", { name: option }));
}

describe("the settings of mouse actions", () => {
  it("shows that a new MOUSE_DOWN happens where the mouse is", () => {
    show("MOUSE_DOWN", getDefaultConfig("MOUSE_DOWN"));
    expect(
      screen.getByRole("combobox", { name: "Target (Optional)" })
    ).toHaveTextContent("Current Position");
  });

  it("shows a button saved under its old name and moves it when edited", async () => {
    const config = show("MOUSE_DOWN", { button: "middle" });
    const button = screen.getByRole("combobox", { name: "Button" });
    expect(button).toHaveTextContent("Middle");
    await choose("Button", "Right");
    expect(config()).toEqual({ mouseButton: "RIGHT" });
  });

  it("stores the coordinates chosen for a click", async () => {
    const config = show("CLICK", {});
    expect(screen.getByRole("combobox", { name: "Target" })).toHaveTextContent(
      "Current Position"
    );
    await choose("Target", "Coordinates");
    const x = screen.getByRole("spinbutton", { name: "X Coordinate" });
    await userEvent.type(x, "7");
    expect(config()).toEqual({
      target: { type: "coordinates", coordinates: { x: 7, y: 0 } },
    });
  });

  it("does not show an unlisted target as a listed one", () => {
    show("CLICK", { target: { type: "text", text: "OK" } });
    expect(screen.getByRole("combobox", { name: "Target" })).toHaveTextContent(
      "Another kind of target"
    );
  });

  it("stores how long a click holds and a move takes", async () => {
    const click = show("CLICK", { hold_duration: 5 });
    const hold = screen.getByRole("spinbutton", { name: "Hold Duration (ms)" });
    await userEvent.type(hold, "0");
    expect(click()).toEqual({ pressDuration: 50 });

    const move = show("MOUSE_MOVE", { duration: 9 });
    await userEvent.type(
      screen.getByRole("spinbutton", { name: "Movement Duration (ms)" }),
      "0"
    );
    expect(move()).toEqual({ moveDuration: 90 });
  });

  it("lets a double click be aimed", async () => {
    const config = show("DOUBLE_CLICK", getDefaultConfig("DOUBLE_CLICK"));
    await choose("Target", "Last Find Result");
    expect(config()).toEqual({ target: { type: "lastFindResult" } });
  });

  it.each([
    [{ x: 1, y: 2 }, "Another kind of target"],
    [{ type: "image", imageIds: [] }, "Select target image"],
  ])("shows what a drag that ends at %j has", (destination, text) => {
    show("DRAG", { source: { type: "lastFindResult" }, destination });
    expect(screen.getByRole("button", { name: "image: none" })).toHaveAttribute(
      "title",
      text
    );
  });

  it("converts a drag saved under old names when it is edited", async () => {
    const config = show("DRAG", {
      from: "Last Find Result",
      to: "old",
      drag_duration: 20,
      smooth_movement: true,
      removedImageTo: "Gone",
    });
    expect(screen.getByRole("combobox", { name: "From" })).toHaveTextContent(
      "Last Find Result"
    );
    expect(
      screen.getByRole("spinbutton", { name: "Drag Duration (ms)" })
    ).toHaveValue(20);

    await userEvent.click(screen.getByRole("button", { name: "image: old" }));
    await choose("From", "Coordinates");
    expect(config()).toEqual({
      source: { type: "coordinates", coordinates: { x: 0, y: 0 } },
      destination: { type: "image", imageIds: ["new"] },
      dragDuration: 20,
    });
  });
});

describe("the settings of the wait for vanish and the keys", () => {
  it("stores the image that has to vanish in the library's list", async () => {
    const config = show("VANISH", {
      target: { type: "image", imageId: "old" },
      removedImage: "Gone",
    });
    await userEvent.click(screen.getByRole("button", { name: "image: old" }));
    expect(config()).toEqual({ target: { type: "image", imageIds: ["new"] } });
  });

  it("stores a combination by the library's key names", async () => {
    const config = show("KEY_PRESS", { key: "{ESCAPE}" });
    expect(screen.getByText("Escape")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Special Keys" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "⌃C Copy" }));
    expect(config()).toEqual({ keys: ["c"], modifiers: ["ctrl"] });
    expect(screen.getByText("Ctrl + C")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Special Keys" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "F1" }));
    expect(config()).toEqual({ keys: ["f1"] });
  });
});
