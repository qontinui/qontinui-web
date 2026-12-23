/**
 * Only src/components/ui/code-editor.tsx may import `@monaco-editor/react`: any
 * other import would load Monaco from cdn.jsdelivr.net. The rules are resolved
 * from the live eslint config, so a later entry that overrides either one
 * fails this suite.
 */

import { describe, expect, it } from "vitest";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint, Linter } from "eslint";

const eslint = new ESLint({
  cwd: dirname(dirname(fileURLToPath(import.meta.url))),
});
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

const STATIC = 'import Editor from "@monaco-editor/react";';
const DYNAMIC = 'const load = () => import("@monaco-editor/react");';

describe("@monaco-editor/react imports", () => {
  it.each(["src/components/x.tsx", "src/app/x/page.tsx", "src/lib/api/x.ts"])(
    "fails a static and a dynamic import in %s",
    async (filePath) => {
      for (const code of [STATIC, DYNAMIC]) {
        const messages = await flagged(code, filePath);
        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain("@/components/ui/code-editor");
      }
    }
  );

  it("allows the wrapper's import", async () => {
    expect(await flagged(STATIC, "src/components/ui/code-editor.tsx")).toEqual(
      []
    );
  });
});
