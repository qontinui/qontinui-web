import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Panel } from "./Panel";

/** A search that hides the open form as long as it finds nothing. */
function Page() {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  return (
    <>
      <input
        aria-label="Search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <button onClick={() => setOpen(true)}>Edit</button>
      {open && query === "" && <Panel heading="Edit the rule">Form</Panel>}
    </>
  );
}

describe("Panel", () => {
  it("takes the focus when a button opens it", async () => {
    render(<Page />);
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("group", { name: "Edit the rule" })).toHaveFocus();
  });

  it("leaves it in the search that brings it back", async () => {
    render(<Page />);
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const search = screen.getByRole("textbox", { name: "Search" });
    await userEvent.type(search, "z{Backspace}new");
    expect(search).toHaveValue("new");
    expect(search).toHaveFocus();
  });
});
