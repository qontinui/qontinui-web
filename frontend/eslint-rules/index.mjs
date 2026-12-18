/**
 * Local ESLint plugin for qontinui-web.
 *
 * Hosts repo-specific rules that don't yet warrant a separate npm package.
 * Add to `eslint.config.mjs` via:
 *
 *   import qontinuiWeb from "./eslint-rules/index.mjs";
 *   ...
 *   { plugins: { "@qontinui-web": qontinuiWeb } }
 *
 * Rules graduate to `@qontinui/ui-bridge-eslint-plugin` (the shared
 * package at `D:/qontinui-root/ui-bridge/packages/ui-bridge-eslint-plugin/`)
 * once they prove useful enough to other consumers.
 */

import noUnwrappedDestructiveHandler from "./no-unwrapped-destructive-handler.mjs";
import noUnredactedSensitiveInput from "./no-unredacted-sensitive-input.mjs";
import noFatRecordCard from "./no-fat-record-card.mjs";
import noDevStackFallback from "./no-dev-stack-fallback.mjs";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const RULES_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * A digest of every non-test rule source in this directory.
 *
 * `npm run lint` uses ESLint's cache. That cache keys each result on the
 * serialized config, which names a plugin as `meta.name@meta.version`, or by
 * its bare namespace when it declares no meta. Without a version that moves
 * when a rule here is edited, a warm run would replay the old rule's results.
 * Plan 2026-12-18-web-npm-run-lint-relints-every-file-since-next-lints-cache-went-away.
 */
export function rulesSourceDigest(dir = RULES_DIR) {
  const hash = createHash("sha256");
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs"))
    .sort();
  for (const name of files) {
    hash
      .update(name)
      .update("\0")
      .update(readFileSync(`${dir}/${name}`))
      .update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

const qontinuiWebPlugin = {
  meta: {
    name: "@qontinui-web/eslint-rules",
    version: `0.0.0-${rulesSourceDigest()}`,
  },
  rules: {
    "no-unwrapped-destructive-handler": noUnwrappedDestructiveHandler,
    "no-unredacted-sensitive-input": noUnredactedSensitiveInput,
    "no-fat-record-card": noFatRecordCard,
    "no-dev-stack-fallback": noDevStackFallback,
  },
};

export default qontinuiWebPlugin;
