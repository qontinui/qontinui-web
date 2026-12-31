import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { AuthDialog } from "./auth-dialog";

function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Sign in here
      </button>
      <AuthDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

describe("AuthDialog", () => {
  it("gives the focus back to the button that opened it", async () => {
    render(<Page />);
    const opener = screen.getByRole("button", { name: "Sign in here" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Sign in" });
    await waitFor(() =>
      expect(dialog).toContainElement(document.activeElement as HTMLElement)
    );
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("scrolls in itself where the window is lower than it", async () => {
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in here" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveClass("max-h-[100dvh]", "overflow-y-auto");
  });
});
