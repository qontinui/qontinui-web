import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundledDompurifyVersions, copyMonaco } from "./copy-monaco.mjs";

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "copy-monaco-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function put(path, text) {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

function fixture({ installed = "1.2.3", locked = "1.2.3", banner = "3.2.7", pin = "3.2.7" } = {}) {
  put("node_modules/monaco-editor/package.json", JSON.stringify({ version: installed }));
  put("node_modules/monaco-editor/min/vs/loader.js", "loader");
  put("node_modules/monaco-editor/min/vs/assets/api.js", banner ? `/*! @license DOMPurify ${banner} | (c) */` : "no banner");
  const entry = { version: locked, dependencies: pin ? { dompurify: pin } : {} };
  put("package-lock.json", JSON.stringify({ packages: { "node_modules/monaco-editor": entry } }));
}

describe("copyMonaco", () => {
  it("copies min/vs under the version and removes any other version", () => {
    fixture();
    put("public/monaco/0.0.1/vs/loader.js", "stale");
    expect(copyMonaco(dir)).toMatchObject({ version: "1.2.3", dompurify: "3.2.7" });
    expect(readFileSync(join(dir, "public/monaco/1.2.3/vs/loader.js"), "utf8")).toBe("loader");
    expect(readdirSync(join(dir, "public/monaco"))).toEqual(["1.2.3"]);
    expect(readdirSync(dir).sort()).toEqual(["node_modules", "package-lock.json", "public"]);
  });

  it("leaves a complete copy alone", () => {
    fixture();
    copyMonaco(dir);
    const served = join(dir, "public/monaco/1.2.3/vs/loader.js");
    utimesSync(served, 1000, 1000);
    copyMonaco(dir);
    expect(statSync(served).mtimeMs).toBe(1_000_000);
  });

  it.each([
    ["lost a file", () => rmSync(join(dir, "public/monaco/1.2.3/vs/assets/api.js"))],
    ["has other bytes", () => put("public/monaco/1.2.3/vs/loader.js", "LOADER")],
    ["has a file too many", () => put("public/monaco/1.2.3/vs/extra.js", "extra")],
  ])("replaces a copy that %s", (_, damage) => {
    fixture();
    copyMonaco(dir);
    damage();
    copyMonaco(dir);
    const vs = join(dir, "public/monaco/1.2.3/vs");
    expect(readdirSync(vs).sort()).toEqual(["assets", "loader.js"]);
    expect(readFileSync(join(vs, "loader.js"), "utf8")).toBe("loader");
    expect(existsSync(join(vs, "assets/api.js"))).toBe(true);
  });

  it.each(["build", "analyze"])("is the first step of `npm run %s`, not a hook a renamed script would drop", (name) => {
    const { scripts } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../package.json"), "utf8"));
    expect(scripts[name]).toMatch(/^node scripts\/copy-monaco\.mjs && .*next build/);
  });

  it.each([
    ["the bundle's DOMPurify is not the lock's pin", { banner: "3.2.6" }, /bundles DOMPurify 3\.2\.6 .* pins 3\.2\.7/],
    ["the bundle carries no banner", { banner: null }, /no license banner found/],
    ["the lock carries no pin", { pin: null }, /pins none/],
    ["the installed Monaco is not the locked one", { installed: "1.2.4" }, /1\.2\.4 is installed but package-lock\.json holds 1\.2\.3/],
  ])("refuses, copying nothing, when %s", (_, options, message) => {
    fixture(options);
    expect(() => copyMonaco(dir)).toThrow(message);
    expect(existsSync(join(dir, "public"))).toBe(false);
  });

  it("finds the installed Monaco's banner, equal to the lock's pin", () => {
    const frontend = join(dirname(fileURLToPath(import.meta.url)), "..");
    const lock = JSON.parse(readFileSync(join(frontend, "package-lock.json"), "utf8"));
    expect(bundledDompurifyVersions(join(frontend, "node_modules/monaco-editor/min/vs"))).toEqual([
      lock.packages["node_modules/monaco-editor"].dependencies.dompurify,
    ]);
  });
});
