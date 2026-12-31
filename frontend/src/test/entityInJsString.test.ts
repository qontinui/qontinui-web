import { describe, expect, it } from "vitest";
import { sourceOf } from "./costRenderScan";
import {
  ENTITY_SCAN_EXEMPT,
  entityScanScope,
  findEntityInJsStrings,
} from "./entityInJsString";

const REAL_PAGE = "app/(marketing)/runner/download/page.tsx";

describe("findEntityInJsStrings", () => {
  it.each([
    ["an array element", `const a = <A symptoms={["won&apos;t"]} />;`],
    ["a property value", `const a = { problem: "won&apos;t" };`],
    ["a template literal", "const a = <pre>{`doesn&apos;t`}</pre>;"],
    ["a template head", "const a = `won&apos;t ${b}`;"],
    ["a template middle", "const a = `${b} won&apos;t ${c}`;"],
    ["a template tail", "const a = `${b} won&apos;t`;"],
    [
      "a string in an attribute expression",
      `const a = <A b={"won&apos;t"} />;`,
    ],
    ["a decimal reference", `const a = "won&#39;t";`],
    ["a hex reference", `const a = "won&#x27;t";`],
  ])("flags %s", (_name, text) => {
    expect(findEntityInJsStrings("fixture.tsx", text)).toEqual([
      { line: 1, text },
    ]);
  });

  it.each([
    ["a JSX attribute string", `const a = <A b="won&apos;t" />;`],
    ["JSX text", `const a = <p>won&apos;t</p>;`],
    ["a comment", `// won&apos;t`],
    ["a bare ampersand", `const a = "AT&T";`],
  ])("passes %s", (_name, text) => {
    expect(findEntityInJsStrings("fixture.tsx", text)).toEqual([]);
  });

  it("reports every entity of one literal", () => {
    const text = "const a = `won&apos;t\ncan&apos;t`;";
    expect(
      findEntityInJsStrings("fixture.tsx", text).map((hit) => hit.line)
    ).toEqual([1, 2]);
  });

  it("names the entity's own line inside a multi-line template", () => {
    const text = "const a = `first\nsecond\nwon&apos;t`;";
    expect(findEntityInJsStrings("fixture.tsx", text)).toEqual([
      { line: 3, text: "won&apos;t`;" },
    ]);
  });
});

describe("HTML entities in src/ JavaScript strings", () => {
  it("has none outside the exempt escapers", () => {
    const scope = entityScanScope();
    // A floor well below the real count, so a walk that finds little fails.
    expect(scope.length).toBeGreaterThan(3000);
    expect(scope).toContain(REAL_PAGE);

    const hits = scope
      .filter((file) => !ENTITY_SCAN_EXEMPT.has(file))
      .flatMap((file) =>
        findEntityInJsStrings(file, sourceOf(file)).map(
          (hit) => `${file}:${hit.line}: ${hit.text}`
        )
      );
    expect(
      hits,
      `React renders these entities literally; write the character itself. If one is a code sample ("&config;"), exempt its file with the reason:\n${hits.join("\n")}`
    ).toEqual([]);
  }, 120_000);

  it.each([
    ["app/api/grounding-isolated/route.ts", 5],
    ["lib/image-slots/svg-allowlist.ts", 4],
    ["services/workflow-dependency-analyzer.ts", 5],
  ])("still needs the exemption for %s", (file, count) => {
    expect(ENTITY_SCAN_EXEMPT.has(file)).toBe(true);
    expect(findEntityInJsStrings(file, sourceOf(file))).toHaveLength(count);
  });

  it("exempts nothing the previous test does not check", () => {
    expect(ENTITY_SCAN_EXEMPT.size).toBe(3);
  });

  it("goes red when an entity is written into a real page", () => {
    const text = sourceOf(REAL_PAGE);
    const broken = text.replace(
      "Windows 10 or later",
      "Windows 10 &amp; later"
    );
    expect(broken).not.toBe(text);
    expect(findEntityInJsStrings(REAL_PAGE, broken)).toHaveLength(1);
  });
});
