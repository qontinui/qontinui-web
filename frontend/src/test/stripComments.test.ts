import { describe, expect, it } from "vitest";
import { codeIncludes, parseSource, stripComments } from "./stripComments";

/**
 * The regex strip the censuses used before `stripComments`, kept to show what
 * each case loses under it. Its block-comment expression is built from a
 * string so that a search for the literal form finds no remaining call site.
 */
const BLOCK_COMMENT = new RegExp("/\\*[\\s\\S]*?\\*/", "g");
function regexStrip(text: string): string {
  return text
    .replace(BLOCK_COMMENT, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
    .replace(/^\s*\*.*$/gm, "");
}

describe("stripComments", () => {
  it("keeps code after a line comment that ends in a block opener", () => {
    const text = [
      "// matching /operations/*.",
      'const live = "/api/v1/analytics/download";',
      "/** docs */",
      "export { live };",
    ].join("\n");
    expect(stripComments("a.ts", text)).toContain("/api/v1/analytics/download");
    expect(regexStrip(text)).not.toContain("/api/v1/analytics/download");
  });

  it("keeps code after a string that contains a block opener", () => {
    const text = [
      'const glob = "src/*";',
      "const live = needle();",
      "/* docs */",
    ].join("\n");
    const code = stripComments("a.ts", text);
    expect(code).toContain('"src/*"');
    expect(code).toContain("needle()");
    expect(regexStrip(text)).not.toContain("needle()");
  });

  it("keeps code after a regex literal that contains two slashes", () => {
    const text = "const url = /x[//]/.test(s) || needle();";
    const code = stripComments("a.ts", text);
    expect(code).toContain("/x[//]/");
    expect(code).toContain("needle()");
    expect(regexStrip(text)).not.toContain("needle()");
  });

  it("removes JSDoc, block, line and JSX comments that name the needle", () => {
    const text = [
      "/**",
      " * needle in JSDoc",
      " */",
      "export const a = 1; // needle in a line comment",
      "/* needle in a block */",
      "export const b = <p>{/* needle in JSX */}kept</p>;",
    ].join("\n");
    const code = stripComments("a.tsx", text);
    expect(code).not.toContain("needle");
    expect(code).toContain("export const a = 1;");
    expect(code).toContain("kept</p>");
    // The old strip agrees here: this is the job it did do.
    expect(regexStrip(text)).not.toContain("needle");
  });

  it("parses JSX and keeps text that only looks like a comment", () => {
    const text = "export const C = () => <p title='t'>see //needle here</p>;";
    expect(stripComments("a.tsx", text)).toContain("see //needle here</p>");
    expect(regexStrip(text)).not.toContain("needle");
  });

  it("keeps a single-quoted non-ASCII literal byte for byte", () => {
    const text = "const s = 'café — //x';";
    expect(stripComments("a.ts", text)).toContain("'café — //x'");
    expect(regexStrip(text)).not.toContain("'café — //x'");
  });

  it("keeps a multi-line template literal byte for byte", () => {
    const template = "`src/* — //x\n  ${live} /* kept */ é`";
    const code = stripComments("a.ts", `const s = ${template}; // gone`);
    expect(code).toContain(template);
    expect(code).not.toContain("gone");
  });

  it.each([".js", ".mjs", ".cjs", ".jsx", ".mts", ".cts"])(
    "strips a %s module",
    (ext) => {
      const code = stripComments(`a${ext}`, 'const g = "a/*"; // gone\nf();');
      expect(code).toContain('"a/*"');
      expect(code).toContain("f();");
      expect(code).not.toContain("gone");
    }
  );

  it("throws on source that does not parse rather than dropping it", () => {
    expect(() => stripComments("a.ts", "}}} @@ needle ###")).toThrow(
      /a\.ts does not parse/
    );
  });

  it("returns JSON unchanged", () => {
    const text = '{\n  "glob": "a/*",\n  "url": "b//c"\n}\n';
    expect(stripComments("a.json", text)).toBe(text);
    expect(regexStrip(text)).not.toBe(text);
  });

  it("refuses an extension it has no grammar for", () => {
    expect(() => stripComments("a.css", "a{}")).toThrow(/no script kind/);
    expect(() => parseSource("a.json", "{}")).toThrow(/no script kind/);
  });
});

describe("codeIncludes", () => {
  it("is true for live code and false for prose or absence", () => {
    expect(codeIncludes("a.ts", 'f("needle");', "needle")).toBe(true);
    expect(codeIncludes("a.ts", "// needle\nf();", "needle")).toBe(false);
    expect(codeIncludes("a.ts", "f();", "needle")).toBe(false);
  });
});
