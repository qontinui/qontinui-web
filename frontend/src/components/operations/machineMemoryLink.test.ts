import { describe, expect, it } from "vitest";
import { machineMemoryHref, machineNamedIn } from "./machineMemoryLink";

describe("the link to a machine's memory", () => {
  it.each(["spaceship", "box 7/a", "100%", "Ünal's PC"])(
    "names %s in a way the page understands",
    (hostname) => {
      const href = machineMemoryHref(hostname);
      expect(href.startsWith("/admin/coord/devops#")).toBe(true);
      const { hash } = new URL(href, "https://example.test");
      expect(machineNamedIn(hash)).toBe(hostname);
    }
  );

  it("copes with a hash that is not one of these links", () => {
    expect(machineNamedIn("")).toBeNull();
    expect(machineNamedIn("#spaceship")).toBeNull();
    expect(machineNamedIn("#memory-100%")).toBe("100%");
  });
});
