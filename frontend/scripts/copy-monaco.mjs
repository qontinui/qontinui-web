/**
 * copy-monaco.mjs: put the installed monaco-editor's `min/vs` under
 * `public/monaco/<version>/vs`, so the editors load Monaco from web's own
 * origin at the version the lock holds (src/components/ui/code-editor.tsx
 * names the same path). Run by `predev` and, as their first step, by `build` and
 * `analyze`; the output is gitignored.
 *
 * It refuses, and so fails the build, when the bytes it would serve are not
 * the ones the lock describes. The npm audit gate
 * (scripts/ci-npm-audit-gate.mjs) reads the lock alone and judges the
 * DOMPurify it says Monaco bundles, so this check is what ties that reading to
 * the copy the browser runs.
 *
 * Plan: 2026-12-18-web-runs-monaco-from-jsdelivr-so-npm-audit-cannot-see-the-dompurify-the-browser-executes, Phase 1.
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BANNER_RE = /@license DOMPurify (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g;

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** The path of every file under `dir`, relative to it, sorted. */
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

/** Whether `copy` holds exactly the files `source` does, byte for byte. */
function isSameTree(source, copy) {
  if (!existsSync(copy)) return false;
  const files = filesUnder(source);
  return (
    files.join("\n") === filesUnder(copy).join("\n") &&
    files.every((file) => readFileSync(join(source, file)).equals(readFileSync(join(copy, file))))
  );
}

/** Every distinct DOMPurify version named by a license banner in the .js files under `dir`. */
export function bundledDompurifyVersions(dir) {
  const found = new Set();
  for (const file of filesUnder(dir)) {
    if (!file.endsWith(".js")) continue;
    const text = readFileSync(join(dir, file), "utf8");
    for (const [, version] of text.matchAll(BANNER_RE)) found.add(version);
  }
  return [...found].sort();
}

/**
 * Put a copy of `source` at `<home>/vs`. It is made in a directory of this
 * run's own, outside public/, and moved in whole: two runs started together
 * cannot mix their files, and a failed one leaves the old copy in place.
 */
function replaceCopy(source, home, frontendDir) {
  const staging = mkdtempSync(join(frontendDir, ".monaco-staging-"));
  const old = join(staging, "old");
  try {
    cpSync(source, join(staging, "new", "vs"), { recursive: true });
    mkdirSync(dirname(home), { recursive: true });
    if (existsSync(home)) renameSync(home, old);
    try {
      renameSync(join(staging, "new"), home);
    } catch (e) {
      // Another run may have moved the same copy in first.
      if (!isSameTree(source, join(home, "vs"))) {
        if (existsSync(old) && !existsSync(home)) renameSync(old, home);
        throw e;
      }
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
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

  const root = join(frontendDir, "public", "monaco");
  const target = join(root, version, "vs");
  // A copy already in place is left alone, so a build beside a running dev
  // server does not take its Monaco away.
  if (!isSameTree(source, target)) replaceCopy(source, join(root, version), frontendDir);
  // Only the current version is served: a stale one would ship in the build. So
  // a tab opened before a deploy that changes Monaco's version must be reloaded
  // before it can open an editor.
  for (const name of readdirSync(root)) {
    if (name !== version) rmSync(join(root, name), { recursive: true, force: true });
  }
  return { version, dompurify: pin, target };
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const { version, dompurify, target } = copyMonaco();
  console.warn(`[copy-monaco] monaco-editor ${version} (DOMPurify ${dompurify}) -> ${target}`);
}
