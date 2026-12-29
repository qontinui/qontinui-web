/**
 * Only src/components/markdown/Markdown.tsx may import react-markdown: any other
 * import could show an image from any address. The rules are resolved from the
 * live eslint config, so a later entry that overrides either one fails here.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint, Linter } from "eslint";

const eslint = new ESLint({
  cwd: dirname(dirname(fileURLToPath(import.meta.url))),
});
// The first config load takes seconds, and far longer on a busy machine.
beforeAll(() => eslint.calculateConfigForFile("src/components/x.tsx"), 120_000);

const RULES = ["no-restricted-imports", "no-restricted-syntax"];

async function flagged(code, filePath) {
  const { rules } = await eslint.calculateConfigForFile(filePath);
  return new Linter({ configType: "flat" })
    .verify(code, [
      {
        languageOptions: { ecmaVersion: "latest", sourceType: "module" },
        rules: Object.fromEntries(RULES.map((name) => [name, rules[name]])),
      },
    ])
    .map((m) => m.message);
}

const STATIC = 'import ReactMarkdown from "react-markdown";';
const BANNED = [
  STATIC,
  'import { MarkdownHooks as M } from "react-markdown";',
  'import M from "react-markdown/lib/index.js";',
  'export { default } from "react-markdown";',
  'const load = () => import("react-markdown");',
  "const load = () => import(`react-markdown`);",
];

describe("react-markdown imports", () => {
  it.each([
    "src/components/x.tsx",
    "src/app/x/page.tsx",
    "src/lib/api/x.ts",
    "src/components/ui/code-editor.tsx",
  ])("fails every form of import in %s", async (filePath) => {
    for (const code of BANNED) {
      const messages = await flagged(code, filePath);
      expect(messages, code).toHaveLength(1);
      expect(messages[0]).toContain("@/components/markdown/Markdown");
    }
  });

  it("does not take another package for it", async () => {
    const code =
      'import x from "react-markdown-editor"; import y from "./react-markdown";';
    expect(await flagged(code, "src/components/x.tsx")).toEqual([]);
  });

  it("allows the shared component's import, and still bans Monaco there", async () => {
    const file = "src/components/markdown/Markdown.tsx";
    expect(await flagged(STATIC, file)).toEqual([]);
    expect(await flagged('import "monaco-editor";', file)).toHaveLength(1);
  });
});
