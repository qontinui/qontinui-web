// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const NAME = "check-doc-code-refs.mjs";

// The script finds the repo from its own path, so each case runs a COPY of it
// inside a temp repo. `typescript` resolves through the linked node_modules.
let repo;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "check-doc-code-refs-"));
  mkdirSync(join(repo, "frontend/scripts"), { recursive: true });
  copyFileSync(join(SCRIPTS, NAME), join(repo, "frontend/scripts", NAME));
  symlinkSync(
    join(SCRIPTS, "..", "node_modules"),
    join(repo, "frontend/node_modules"),
    process.platform === "win32" ? "junction" : "dir"
  );
});
// `rmSync` removes the link itself, never what it points at.
afterEach(() => rmSync(repo, { recursive: true, force: true }));

function put(path, lines) {
  const full = join(repo, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, lines.join("\n") + "\n");
}

/** A doc whose one code fence holds `lines`. */
function doc(...lines) {
  put("docs/guide.md", ["# Guide", "", "```ts", ...lines, "```"]);
}

function check() {
  const run = spawnSync(
    process.execPath,
    [join(repo, "frontend/scripts", NAME)],
    { encoding: "utf8" }
  );
  return { code: run.status, out: run.stdout + run.stderr };
}

/** The clean verdict: exit 0 AND the summary that says a doc was scanned. */
function expectClean() {
  const { code, out } = check();
  expect(out).toMatch(/Scanned 1 markdown files/);
  expect(out).toMatch(/TOTAL\s+0\n/);
  expect(code).toBe(0);
}

describe("check-doc-code-refs reads comments the way the compiler does", () => {
  it("finds an export after a regex literal that holds a comment opener", () => {
    put("frontend/src/a.ts", [
      "const a = /[/*]/;",
      "export const Found = 1;",
      "/* a later block comment */",
      "export const use = a;",
    ]);
    doc('import { Found } from "@/a";');
    expectClean();
  });

  it.each([
    ["a class of comment characters", "  first = /[/*]/;"],
    [
      "an escaped double slash",
      "  static g(s: string) { return /\\/\\//.test(s); }",
    ],
  ])("finds a method after a member whose regex is %s", (_what, member) => {
    put("frontend/src/k.ts", [
      "export class K {",
      member,
      "  static later() {",
      "    return 1;",
      "  }",
      "}",
    ]);
    doc('import { K } from "@/k";', "K.later();");
    expectClean();
  });

  it.each([
    [
      "a two-line className",
      [
        '<a className="one',
        '  two" onClick={() => {',
        "      go();",
        "    }} />",
      ],
    ],
    [
      "an attribute ending in a backslash",
      ['<a title="C:\\" onClick={() => {', "      go();", "    }} />"],
    ],
  ])("finds a method after one returning JSX with %s", (_what, jsx) => {
    put("frontend/src/v.tsx", [
      "declare function go(): void;",
      "export class V {",
      "  static view() {",
      `    return ${jsx[0]}`,
      ...jsx.slice(1).map((line) => `    ${line}`),
      "  }",
      "  static later() {",
      "    return 1;",
      "  }",
      "}",
    ]);
    doc('import { V } from "@/v";', "V.later();");
    expectClean();
  });

  it("knows the first member of a union written with a leading pipe", () => {
    put("frontend/src/u.ts", [
      "export interface Conflict {",
      "  resolution:",
      '    | "KeepLocal"',
      '    | "KeepRemote";',
      "}",
    ]);
    put("docs/architecture/sync.md", [
      "# Sync",
      "",
      "Either `KeepLocal` or `KeepRemote`.",
    ]);
    expectClean();
  });

  it("still reports a name exported only inside a comment", () => {
    put("frontend/src/c.ts", [
      "// export const Ghost = 1;",
      "/* export const Ghost = 2; */",
      "export const real = 1;",
    ]);
    doc('import { Ghost } from "@/c";');
    const { code, out } = check();
    expect(out).toMatch(/docs\/guide\.md:\d+: \[missing-export\].*Ghost/);
    expect(code).toBe(1);
  });

  it("fails as an internal error, naming the file, when a source does not parse", () => {
    put("frontend/src/broken.ts", ["export const ok = 1;", "const = ;"]);
    doc('import { ok } from "@/broken";');
    const { code, out } = check();
    expect(out).toMatch(/internal error/);
    expect(out).toMatch(/broken\.ts/);
    expect(code).toBe(2);
  });
});
