#!/usr/bin/env node
// @ts-check
//
// captured-routes.mjs — the job summary's "captured routes" line.
//
// Counts the routes in routes.json that have BOTH a snapshot and a frame, out
// of all of them, and names each missing one with the reason its capture
// recorded (`.artifacts/diagnostics/<id>.failure.txt`, written by
// style-capture.spec.ts). style-gate.yml appends the output to the job summary.
//
// USAGE  node tests/e2e/style-gate/captured-routes.mjs

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * @param {string} dir the style-gate directory
 * @returns {string} markdown
 */
export function capturedRoutesReport(dir) {
  const artifacts = join(dir, ".artifacts");
  /** @type {{ routes: { id: string }[] }} */
  const { routes } = JSON.parse(readFileSync(join(dir, "routes.json"), "utf8"));
  const missing = routes.filter(
    ({ id }) =>
      !existsSync(join(artifacts, "snapshots", `${id}.json`)) ||
      !existsSync(join(artifacts, "frames", `${id}.png`))
  );
  const lines = missing.map(({ id }) => {
    const file = join(artifacts, "diagnostics", `${id}.failure.txt`);
    const reason = existsSync(file)
      ? readFileSync(file, "utf8").trim()
      : "its capture did not run; see the capture step's log";
    return `- missing \`${id}\`: ${reason}`;
  });
  return [
    `**Captured routes: ${routes.length - missing.length} of ${routes.length}**`,
    ...(lines.length > 0 ? ["", ...lines] : []),
  ].join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  console.log(capturedRoutesReport(dirname(fileURLToPath(import.meta.url))));
}
