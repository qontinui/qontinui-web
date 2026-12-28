import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { ActionListEditor } from "./ActionListEditor";

describe("ActionListEditor", () => {
  it("shows no stray 0 when no action is required", () => {
    const { container } = render(
      <ActionListEditor
        label="Then"
        actionIds={[]}
        onChange={() => {}}
        minActions={0}
      />
    );
    const text = [...container.firstElementChild!.childNodes].filter(
      (node) => node.nodeType === Node.TEXT_NODE
    );
    expect(text).toEqual([]);
  });
});
