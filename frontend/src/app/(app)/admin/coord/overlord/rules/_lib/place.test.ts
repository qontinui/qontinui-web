import { describe, expect, it } from "vitest";
import { placeOf, withPlace } from "./place";

const at = (search: string) => placeOf(new URLSearchParams(search));

describe("placeOf", () => {
  it("reads which list, which rule and which version the address names", () => {
    expect(at("heading=verdicts&rule=one&version=3")).toEqual({
      heading: "verdicts",
      rule: "one",
      version: 3,
      add: null,
    });
    expect(at("")).toEqual({
      heading: null,
      rule: null,
      version: null,
      add: null,
    });
  });

  it("takes only a whole number above 0 for a version", () => {
    for (const version of ["0", "-1", "1.5", "old", ""]) {
      expect(at(`rule=one&version=${version}`).version).toBeNull();
    }
  });
});

describe("withPlace", () => {
  it("names the new place and drops the old one", () => {
    expect(
      withPlace("?heading=verdicts&rule=one&version=3", { heading: "close" })
    ).toBe("?heading=close");
    expect(withPlace("?rule=one", {})).toBe("");
  });

  it("keeps what does not belong to this page", () => {
    expect(withPlace("?from=menu&add=new", { rule: "one" })).toBe(
      "?from=menu&rule=one"
    );
  });
});
