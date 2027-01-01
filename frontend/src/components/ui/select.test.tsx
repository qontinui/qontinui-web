/**
 * jsdom has no layout, so this pins the height class the trigger ends up with.
 * The default height must be a plain class: behind a `data-[size=…]:` variant,
 * tailwind-merge keeps it beside a caller's `h-8` and the variant wins.
 */

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Select, SelectTrigger } from "./select";

function triggerClasses(props: React.ComponentProps<typeof SelectTrigger>) {
  render(
    <Select>
      <SelectTrigger {...props} />
    </Select>
  );
  return screen.getByRole("combobox").className.split(/\s+/);
}

const heights = (classes: string[]) => classes.filter((c) => /(^|:)h-/.test(c));

describe("SelectTrigger height", () => {
  it.each([
    ["no size and no class", {}, "h-9"],
    ['size="sm"', { size: "sm" as const }, "h-8"],
    ["a caller's h-8", { className: "h-8" }, "h-8"],
    ["a caller's h-7", { className: "h-7" }, "h-7"],
    [
      'a caller\'s h-7 over size="sm"',
      { size: "sm" as const, className: "h-7" },
      "h-7",
    ],
  ])("with %s, carries exactly one height", (_name, props, expected) => {
    expect(heights(triggerClasses(props))).toEqual([expected]);
  });

  it("still publishes its size as data-size", () => {
    triggerClasses({ size: "sm" });
    expect(screen.getByRole("combobox").getAttribute("data-size")).toBe("sm");
  });
});
