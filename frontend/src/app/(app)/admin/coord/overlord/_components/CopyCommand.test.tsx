import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CopyCommand } from "./CopyCommand";

const copyButton = () =>
  screen.getByRole("button", { name: "Copy the command" });

afterEach(() => vi.unstubAllGlobals());

it("copies the command and says so", async () => {
  const user = userEvent.setup();
  render(<CopyCommand command="/next-move abc" />);
  await user.click(copyButton());
  expect(await screen.findByText("Copied.")).toBeInTheDocument();
  expect(await navigator.clipboard.readText()).toBe("/next-move abc");
});

it("tells you to select the text when the browser refuses", async () => {
  const user = userEvent.setup();
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("no"));
  render(<CopyCommand command="/next-move abc" />);
  await user.click(copyButton());
  expect(
    await screen.findByText("It could not be copied. Select the text.")
  ).toBeVisible();
  expect(screen.queryByText("Copied.")).toBeNull();
});

it("tells you to select the text when the browser has no clipboard", async () => {
  render(<CopyCommand command="/next-move abc" />);
  vi.stubGlobal("navigator", { clipboard: undefined });
  await act(async () => copyButton().click());
  expect(
    screen.getByText("It could not be copied. Select the text.")
  ).toBeVisible();
});
