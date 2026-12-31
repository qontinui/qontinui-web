/**
 * mermaid renders a `$$...$$` label through KaTeX.
 *
 * Plan 2026-12-07-qontinui-web-has-89-open-npm-advisories-that-no-plan-fixes,
 * Phase 6 (D6): `overrides.mermaid.katex` moves the katex copy mermaid loads
 * from 0.16 to 0.18. No qontinui-web page mounts mermaid or katex, so this test
 * is the one proof that mermaid's math path still renders on the copy mermaid
 * resolves. It proves the render path, not the version: it passes on the lock
 * before the override as well. `npm audit` before and after proves the version.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// jsdom does no SVG layout, and mermaid measures every label and edge while it
// lays out a flowchart. Give each SVG element a fixed box. The test asserts
// markup only, never geometry.
type LayoutStubs = Record<string, PropertyDescriptor | undefined>;
const STUBBED = [
  "getBBox",
  "getComputedTextLength",
  "getTotalLength",
  "getPointAtLength",
] as const;
const saved: LayoutStubs = {};

beforeAll(() => {
  const proto = window.SVGElement.prototype as unknown as Record<
    string,
    unknown
  >;
  const stubs: Record<(typeof STUBBED)[number], unknown> = {
    getBBox: () => ({ x: 0, y: 0, width: 40, height: 20 }),
    getComputedTextLength: () => 40,
    getTotalLength: () => 100,
    getPointAtLength: () => ({ x: 0, y: 0 }),
  };
  for (const name of STUBBED) {
    saved[name] = Object.getOwnPropertyDescriptor(proto, name);
    Object.defineProperty(proto, name, {
      configurable: true,
      writable: true,
      value: stubs[name],
    });
  }
});

afterAll(() => {
  const proto = window.SVGElement.prototype as unknown as Record<
    string,
    unknown
  >;
  for (const name of STUBBED) {
    const descriptor = saved[name];
    if (descriptor) Object.defineProperty(proto, name, descriptor);
    else delete proto[name];
  }
});

describe("mermaid with a KaTeX label", () => {
  it("renders $$x^2$$ in a flowchart node as KaTeX markup", async () => {
    const { default: mermaid } = await import("mermaid");
    // legacyMathML lets KaTeX render whether or not this jsdom defines
    // MathMLElement; without one, mermaid would print "MathML is unsupported".
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      legacyMathML: true,
    });

    const { svg } = await mermaid.render(
      "mermaid-katex-probe",
      'flowchart LR\n  A["$$x^2$$"] --> B["plain"]'
    );

    expect(svg).toContain('class="katex"');
    // KaTeX parsed the expression: x^2 is a superscript of x by 2 in MathML.
    expect(svg).toMatch(/<msup>\s*<mi>x<\/mi>\s*<mn>2<\/mn>\s*<\/msup>/);
    expect(svg).not.toContain("$$x^2$$");
    expect(svg).not.toContain("MathML is unsupported");
    // The plain node still renders as text beside it.
    expect(svg).toContain("plain");
  });
});
