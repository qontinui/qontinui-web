/**
 * Only src/components/ui/code-editor.tsx may import Monaco's packages: any
 * other import would load Monaco from cdn.jsdelivr.net or bundle a second copy. The rules are resolved
 * from the live eslint config, so a later entry that overrides either one
 * fails this suite.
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
const REQUIRE_RULE = "@typescript-eslint/no-require-imports";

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

const STATIC = 'import Editor from "@monaco-editor/react";';
const BANNED = [
  STATIC,
  'import * as monaco from "monaco-editor";',
  'import "monaco-editor/esm/vs/editor/editor.api";',
  'import loader from "@monaco-editor/loader";',
  'import Editor from "@monaco-editor/react/dist/index.mjs";',
  'export { Editor } from "@monaco-editor/react";',
  'const load = () => import("@monaco-editor/react");',
  'const load = () => import("monaco-editor");',
  "const load = () => import(`@monaco-editor/react`);",
];

describe("Monaco package imports", () => {
  it.each(["src/components/x.tsx", "src/app/x/page.tsx", "src/lib/api/x.ts"])(
    "fails every form of import in %s",
    async (filePath) => {
      for (const code of BANNED) {
        const messages = await flagged(code, filePath);
        expect(messages, code).toHaveLength(1);
        expect(messages[0]).toContain("@/components/ui/code-editor");
      }
    }
  );

  it("leaves require() to the rule that refuses it everywhere", async () => {
    const { rules } = await eslint.calculateConfigForFile("src/components/x.tsx");
    expect(rules[REQUIRE_RULE][0]).toBe(2);
  });

  it("does not take another package for Monaco", async () => {
    const code =
      'import x from "monaco-editors"; import y from "./monaco-editor"; import z from "monaco-editor-core"; import("monaco-editor-core");';
    expect(await flagged(code, "src/components/x.tsx")).toEqual([]);
  });

  it("allows the wrapper's import", async () => {
    expect(await flagged(STATIC, "src/components/ui/code-editor.tsx")).toEqual(
      []
    );
  });
});
