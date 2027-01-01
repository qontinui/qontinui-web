import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AutomationBuilder } from "./AutomationBuilder";

const builder = vi.hoisted(() => ({
  mode: "sequential",
  selectedItem: null as { id: string; name: string } | null,
  selectedAction: null,
  collaborators: [],
  handleSelectItem: vi.fn(),
}));
vi.mock("./hooks/useBuilderState", () => ({
  useBuilderState: () => builder,
}));
vi.mock("./components/ItemMetadataPanel", () => ({
  ItemMetadataPanel: () => null,
}));
vi.mock("@/components/unified-process-library", () => ({
  UnifiedProcessLibrary: (props: { onSelectItem: (item: unknown) => void }) => (
    <button onClick={() => props.onSelectItem({ id: "a" })}>a workflow</button>
  ),
}));
vi.mock("@/components/action-properties", () => ({
  ActionProperties: () => <p>the properties</p>,
}));
vi.mock("./components/EditorContent", () => ({
  EditorContent: () => <p>the steps</p>,
}));
vi.mock("./components/BuilderModeSelector", () => ({
  BuilderModeSelector: () => null,
}));
vi.mock("./components/BuilderDialogs", () => ({ BuilderDialogs: () => null }));

const PANELS = [
  ["Library", "action-library"],
  ["Steps", "workflow-editor"],
  ["Properties", "properties-panel"],
] as const;

/** The panels a narrow screen shows: `hidden` without a breakpoint hides one. */
function shownWhenNarrow(container: HTMLElement) {
  return PANELS.filter(
    ([, id]) =>
      !container
        .querySelector(`[data-tutorial-id="${id}"]`)!
        .classList.contains("hidden")
  ).map(([label]) => label);
}

describe("AutomationBuilder on a narrow screen", () => {
  it("shows one panel at a time, each reached by its name", async () => {
    const user = userEvent.setup();
    const { container } = render(<AutomationBuilder />);
    const selector = screen.getByRole("group", { name: "Panel to show" });

    expect(shownWhenNarrow(container)).toEqual(["Library"]);
    for (const [label] of [...PANELS].reverse()) {
      const button = within(selector).getByRole("button", { name: label });
      await user.click(button);
      expect(shownWhenNarrow(container)).toEqual([label]);
      expect(button).toHaveAttribute("aria-pressed", "true");
      expect(
        within(selector).getAllByRole("button", { pressed: true })
      ).toHaveLength(1);
    }
  });

  it("shows the steps of a workflow that is opened, and lets you go back", async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(<AutomationBuilder />);
    builder.selectedItem = { id: "a", name: "Login" };
    rerender(<AutomationBuilder />);
    expect(shownWhenNarrow(container)).toEqual(["Steps"]);

    await user.click(screen.getByRole("button", { name: "Library" }));
    builder.selectedItem = { id: "a", name: "Log in" };
    rerender(<AutomationBuilder />);
    expect(shownWhenNarrow(container)).toEqual(["Library"]);

    builder.mode = "graph";
    rerender(<AutomationBuilder />);
    expect(shownWhenNarrow(container)).toEqual(["Steps"]);
    builder.mode = "sequential";
    builder.selectedItem = null;
  });

  it("shows the steps when the open workflow is chosen again", async () => {
    const user = userEvent.setup();
    builder.selectedItem = { id: "a", name: "Login" };
    const { container } = render(<AutomationBuilder />);
    await user.click(screen.getByRole("button", { name: "Library" }));
    await user.click(screen.getByText("a workflow"));
    expect(builder.handleSelectItem).toHaveBeenCalledWith({ id: "a" });
    expect(shownWhenNarrow(container)).toEqual(["Steps"]);
    builder.selectedItem = null;
  });

  it("shows all three, and no selector, from the lg breakpoint", () => {
    const { container } = render(<AutomationBuilder />);
    expect(screen.getByRole("group", { name: "Panel to show" })).toHaveClass(
      "lg:hidden"
    );
    for (const [, id] of PANELS) {
      const panel = container.querySelector(`[data-tutorial-id="${id}"]`)!;
      expect(panel.className).toMatch(/(^| )lg:(flex|block)( |$)/);
    }
  });
});
