/**
 * copy-monaco.mjs: put the installed monaco-editor's `min/vs` under
 * `public/monaco/<version>/vs`, so the editors load Monaco from web's own
 * origin at the version the lock holds (src/components/ui/code-editor.tsx
 * names the same path). Run by `predev`, `prebuild` and `analyze`; the output
 * is gitignored.
 *
 * It refuses, and so fails the build, when the bytes it would serve are not
 * the ones the lock describes. The npm audit gate
 * (scripts/ci-npm-audit-gate.mjs) reads the lock alone and judges the
 * DOMPurify it says Monaco bundles, so this check is what ties that reading to
 * the copy the browser runs.
 *
 * Plan: 2026-12-18-web-runs-monaco-from-jsdelivr-so-npm-audit-cannot-see-the-dompurify-the-browser-executes, Phase 1.
 */

import { cpSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BANNER_RE = /@license DOMPurify (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g;

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Every distinct DOMPurify version named by a license banner in the .js files under `dir`. */
export function bundledDompurifyVersions(dir) {
  const found = new Set();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    const text = readFileSync(join(entry.parentPath, entry.name), "utf8");
    for (const [, version] of text.matchAll(BANNER_RE)) found.add(version);
  }
  return [...found].sort();
}

/**
 * Copy Monaco for the app at `frontendDir`. Returns { version, dompurify, target };
 * throws when the installed Monaco, the lock and the bundle disagree.
 */
export function copyMonaco(frontendDir = FRONTEND_DIR) {
  const installed = join(frontendDir, "node_modules", "monaco-editor");
  const { version } = readJson(join(installed, "package.json"));
  const locked = readJson(join(frontendDir, "package-lock.json")).packages?.["node_modules/monaco-editor"];
  if (locked?.version !== version) {
    throw new Error(`monaco-editor ${version} is installed but package-lock.json holds ${locked?.version ?? "none"}; run npm ci`);
  }

  const source = join(installed, "min", "vs");
  const banners = bundledDompurifyVersions(source);
  const pin = locked.dependencies?.dompurify;
  if (banners.length !== 1 || banners[0] !== pin) {
    throw new Error(
      `monaco-editor ${version} bundles DOMPurify ${banners.join(", ") || "(no license banner found)"} but package-lock.json says it pins ${pin ?? "none"}; ` +
        "the npm audit gate judges the lock's pin, so it would judge a copy the browser does not run",
    );
  }

  // Only the current version is served: a stale one would ship in the build.
  const root = join(frontendDir, "public", "monaco");
  const target = join(root, version, "vs");
  rmSync(root, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
  return { version, dompurify: pin, target };
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const { version, dompurify, target } = copyMonaco();
  console.warn(`[copy-monaco] monaco-editor ${version} (DOMPurify ${dompurify}) -> ${target}`);
}
