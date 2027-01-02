import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useFocusBack } from "./useFocusBack";

/** An opened entry: its buttons, or the form that one of them opens. */
function Entry({
  form,
  brought = false,
}: {
  form: boolean;
  brought?: boolean;
}) {
  const buttons = useFocusBack(form, brought);
  return form ? (
    <input aria-label="Why" />
  ) : (
    <div ref={buttons} tabIndex={-1} role="group" aria-label="Buttons" />
  );
}
const buttons = () => screen.getByRole("group", { name: "Buttons" });

describe("useFocusBack", () => {
  it("leaves the focus where it is when something merely opens", () => {
    const { rerender } = render(<Entry form={false} />);
    expect(buttons()).not.toHaveFocus();
    rerender(<Entry form={false} />);
    expect(buttons()).not.toHaveFocus();
  });

  it("goes to the buttons when the form closes", () => {
    const { rerender } = render(<Entry form={false} />);
    rerender(<Entry form />);
    rerender(<Entry form={false} />);
    expect(buttons()).toHaveFocus();
  });

  it("leaves it in a field that you write in elsewhere", () => {
    const page = (form: boolean) => (
      <>
        <input aria-label="Search" />
        <Entry form={form} />
      </>
    );
    const { rerender } = render(page(true));
    const search = screen.getByRole("textbox", { name: "Search" });
    search.focus();
    rerender(page(false));
    expect(search).toHaveFocus();
  });

  it("goes there at once when what you did brought you here", () => {
    render(<Entry form={false} brought />);
    expect(buttons()).toHaveFocus();
  });
});
