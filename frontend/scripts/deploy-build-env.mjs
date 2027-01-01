#!/usr/bin/env node
/**
 * The environment the production image is BUILT with.
 *
 * `next build` bakes two kinds of value into its output: every
 * `NEXT_PUBLIC_*` name (inlined into the browser bundle) and the upstreams the
 * rewrite table proxies to (config/backend-rewrite.mjs). In production they
 * come from one host file of `KEY=VALUE` lines, which deploy-frontend.yml
 * mounts into the image build as a BuildKit secret, so no value enters a build
 * argument, `docker history` or the log. This module is the one place that
 * says which names that file may carry.
 *
 *   node scripts/deploy-build-env.mjs check  FILE            names only, no values;
 *                                                            warns of absent optional ones
 *   node scripts/deploy-build-env.mjs digest FILE            sha256 of what a build would use
 *   node scripts/deploy-build-env.mjs exec   FILE -- CMD...  run CMD with those values
 *
 * Exit 1: the file cannot be used (unreadable, malformed, a required name
 * missing, a switch not stated, a refused name present). Exit 2: usage. No arm ever prints a value.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Without these the site is broken, so the build does not start. */
export const REQUIRED = Object.freeze([
  "BACKEND_URL",
  "COORD_URL",
  "NEXT_PUBLIC_API_URL",
]);

/**
 * Switches the file must state as 0 or 1. Off is a valid choice, but the code
 * reads an absent one as off too, so a forgotten line would disable the feature
 * in production with nothing said.
 */
export const STATED = Object.freeze([
  "NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED",
  "NEXT_PUBLIC_UI_BRIDGE_REMOTE_COMMANDS",
]);

/** Passed to the build when present; `check` names each one that is absent. */
export const OPTIONAL = Object.freeze([
  "TELEMETRY_INGEST_UPSTREAM",
  "NEXT_PUBLIC_WS_URL",
  "NEXT_PUBLIC_COGNITO_CLIENT_ID",
  "NEXT_PUBLIC_COGNITO_HOSTED_UI_DOMAIN",
  "NEXT_PUBLIC_COGNITO_SCOPES",
  "NEXT_PUBLIC_GITHUB_APP_SLUG",
  "NEXT_PUBLIC_RUNNER_DOOR_TRANSPORT",
  "NEXT_PUBLIC_TELEMETRY_IGNORE_HOSTS",
  "NEXT_PUBLIC_TELEMETRY_INGEST_URL",
  "NEXT_PUBLIC_TELEMETRY_PAGEVIEW_SAMPLE_RATE",
  "NEXT_PUBLIC_TELEMETRY_SAMPLE_RATE",
]);

/** Development and CI switches that must never reach a production bundle. */
export const REFUSED = Object.freeze([
  "NEXT_PUBLIC_DEV_RESET",
  "NEXT_PUBLIC_ENABLE_DEV_LOCAL_AUTH",
  "NEXT_PUBLIC_ENABLE_SPEC_CI",
  "NEXT_PUBLIC_GROUNDING_GALLERY",
  "NEXT_PUBLIC_HIDE_DEV_OVERLAYS",
]);

/** Set by the build itself, so a value in the file would be ignored. */
export const GENERATED = Object.freeze([
  "NEXT_PUBLIC_BUILD_ID",
  "NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH",
]);

/**
 * `KEY=VALUE` lines; blank lines and `#` comments are skipped, and one pair of
 * matching quotes around a value is dropped (an exported env file has them).
 * Nothing is expanded. Malformed lines are returned by number, never by text.
 */
export function parseEnvFile(text) {
  const values = new Map();
  const malformed = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) {
      malformed.push(index + 1);
      return;
    }
    const quoted = /^(["'])(.*)\1$/.exec(match[2]);
    values.set(match[1], quoted ? quoted[2] : match[2]);
  });
  return { values, malformed };
}

/** What a build would use from `text`, and every reason it could not. */
export function readBuildEnv(text) {
  const { values, malformed } = parseEnvFile(text);
  const accepted = [...REQUIRED, ...STATED, ...OPTIONAL].sort();
  const env = {};
  for (const name of accepted) {
    const value = values.get(name)?.trim();
    if (value) env[name] = value;
  }
  return {
    env,
    malformed,
    missing: REQUIRED.filter((name) => !env[name]),
    unstated: STATED.filter((name) => !["0", "1"].includes(env[name])),
    absent: OPTIONAL.filter((name) => !env[name]),
    refused: REFUSED.filter((name) => values.get(name)?.trim()),
    unused: [...values.keys()].filter(
      (name) => !accepted.includes(name) && !REFUSED.includes(name)
    ),
  };
}

/** Identifies the accepted values without showing them. */
export function buildEnvDigest(env) {
  const canonical = Object.keys(env)
    .sort()
    .map((name) => JSON.stringify([name, env[name]]))
    .join("\n");
  return createHash("sha256").update(canonical).digest("hex");
}

function load(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    console.error(
      `[deploy-build-env] cannot read ${file} (${error.code ?? "unknown error"})`
    );
    process.exit(1);
  }
  const result = readBuildEnv(text);
  const problems = [];
  if (result.malformed.length)
    problems.push(`line(s) not KEY=VALUE: ${result.malformed.join(", ")}`);
  if (result.missing.length)
    problems.push(
      `required but missing or empty: ${result.missing.join(", ")}`
    );
  if (result.unstated.length)
    problems.push(`must be stated as 0 or 1: ${result.unstated.join(", ")}`);
  if (result.refused.length)
    problems.push(
      `not allowed in a production build: ${result.refused.join(", ")}`
    );
  if (problems.length) {
    for (const problem of problems)
      console.error(`[deploy-build-env] ${file}: ${problem}`);
    process.exit(1);
  }
  return result;
}

function main([mode, file, separator, ...command]) {
  if (mode === "digest" && file) {
    console.log(buildEnvDigest(load(file).env));
    return;
  }
  if (mode === "check" && file) {
    const { env, unused, absent } = load(file);
    console.log(`[deploy-build-env] using: ${Object.keys(env).join(", ")}`);
    if (absent.length)
      console.log(
        `::warning title=Frontend build env::not set, so the code's default is built in: ${absent.join(", ")}`
      );
    if (unused.length)
      console.log(
        `[deploy-build-env] not used by a build: ${unused.join(", ")}`
      );
    return;
  }
  if (mode === "exec" && file && separator === "--" && command.length) {
    const { env } = load(file);
    console.log(`[deploy-build-env] using: ${Object.keys(env).join(", ")}`);
    const child = spawnSync(command[0], command.slice(1), {
      env: { ...process.env, ...env },
      stdio: "inherit",
    });
    if (child.error)
      console.error(`[deploy-build-env] could not run ${command[0]}`);
    process.exit(child.status ?? 1);
  }
  console.error(
    "usage: deploy-build-env.mjs check FILE | digest FILE | exec FILE -- CMD..."
  );
  process.exit(2);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main(process.argv.slice(2));
