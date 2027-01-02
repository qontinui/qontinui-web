import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionButton } from "./ActionButton";
import type { ActionButtonProps } from "./ActionButton";

interface Registered {
  id: string;
  label: string;
  customActions: {
    press: {
      effect: string;
      description: string;
      handler: () => Promise<void>;
    };
  };
}
const registered = vi.hoisted(() => ({ latest: null as unknown }));
vi.mock("@qontinui/ui-bridge/react", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUIElement: (element: unknown) => {
    registered.latest = element;
    return { ref: () => undefined };
  },
}));
const onBridge = () => registered.latest as Registered;

const onPress = vi.fn();
function show(props: Partial<ActionButtonProps> = {}): HTMLElement {
  render(
    <ActionButton
      id="save-it"
      label="Save"
      does="Saves the text."
      effect="write"
      onPress={onPress}
      {...props}
    />
  );
  return screen.getByTestId("save-it");
}

beforeEach(() => void onPress.mockReset());

describe("ActionButton", () => {
  it("says to the person and to the UI Bridge what pressing it does", async () => {
    const button = show();
    expect(button).toHaveAccessibleName("Save");
    expect(button).toHaveAttribute("title", "Saves the text.");
    expect(onBridge()).toMatchObject({ id: "save-it", label: "Save" });
    expect(onBridge().customActions.press).toMatchObject({
      effect: "write",
      description: "Saves the text.",
    });
    fireEvent.click(button);
    await onBridge().customActions.press.handler();
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["read", true],
    ["write", false],
    ["destructive", false],
  ] as const)(
    "tells an automated walk whether a button with the effect %s only shows something",
    (effect, only) => {
      const mark = show({ effect }).hasAttribute("data-presentation-nav");
      expect(mark).toBe(only);
    }
  );

  it("does nothing while it is off", async () => {
    const button = show({ disabled: true });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    await expect(onBridge().customActions.press.handler()).rejects.toThrow(
      "The button is off at the moment."
    );
    expect(onPress).not.toHaveBeenCalled();
  });

  it("leaves what cannot be taken back to the click of a person", async () => {
    const button = show({ effect: "destructive", label: "Delete" });
    await expect(onBridge().customActions.press.handler()).rejects.toThrow(
      "Only the click of a person does this."
    );
    // A click that a script made, as every click in this test is.
    vi.spyOn(console, "warn").mockImplementationOnce(() => undefined);
    fireEvent.click(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("says that it is saving until that is done, also when it fails", async () => {
    let end = () => {};
    onPress.mockImplementation(
      () => new Promise<void>((done) => void (end = done))
    );
    const button = show();
    fireEvent.click(button);
    expect(button).toHaveTextContent(/^Saving…$/);
    expect(onBridge().label).toBe("Save");
    await act(async () => end());
    expect(button).toHaveTextContent(/^Save$/);

    onPress.mockRejectedValue(new Error("no"));
    const { handler } = onBridge().customActions.press;
    await act(async () => {
      await expect(handler()).rejects.toThrow("no");
    });
    expect(button).toHaveTextContent(/^Save$/);
  });

  it("says something else meanwhile where that fits better", () => {
    onPress.mockReturnValue(new Promise(() => {}));
    const button = show({ label: "Delete", sending: "Deleting…" });
    fireEvent.click(button);
    expect(button).toHaveTextContent(/^Deleting…$/);
  });

  it("keeps its words when it only shows something", () => {
    onPress.mockReturnValue(new Promise(() => {}));
    const button = show({ effect: "read", label: "Read again" });
    fireEvent.click(button);
    expect(button).toHaveTextContent(/^Read again$/);
  });
});
