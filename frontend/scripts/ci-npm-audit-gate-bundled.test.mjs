/**
 * The npm audit gate judging the packages bundled in Monaco, entered the way
 * the workflow enters it: through main(), with only the child processes and
 * the network replaced. ci-npm-audit-gate.test.mjs covers each part on its own.
 *
 * Plan: 2026-12-18-web-runs-monaco-from-jsdelivr-so-npm-audit-cannot-see-the-dompurify-the-browser-executes, Phase 2.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vitest";

import {
  CONTROL_FILES,
  CONTROL_PAIR,
  EXIT,
  LOCK_FILE,
  MANIFEST_FILE,
  WAIVERS_FILE,
  main,
} from "./ci-npm-audit-gate.mjs";

const GHSA = "GHSA-2222-3333-4444";
const NOW = "2026-12-23T12:00:00Z";
const PUBLISHED = "2026-11-01T00:00:00Z";

const MANIFEST = '{"name":"fixture","version":"1.0.0"}';
const LOCK = JSON.stringify({
  name: "fixture",
  lockfileVersion: 3,
  packages: {
    "": { name: "fixture", version: "1.0.0" },
    "node_modules/monaco-editor": {
      version: "0.55.1",
      dependencies: { dompurify: "3.2.7", marked: "14.0.0" },
    },
  },
});
/** npm's own report: it finds nothing, because it cannot see inside Monaco's bundle. */
const NPM_CLEAN = JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: {},
  metadata: {
    vulnerabilities: {
      info: 0,
      low: 0,
      moderate: 0,
      high: 0,
      critical: 0,
      total: 0,
    },
    dependencies: {
      prod: 1,
      dev: 0,
      optional: 0,
      peer: 0,
      peerOptional: 0,
      total: 1,
    },
  },
});
/** npm's answer over the gate's control tree: the advisory pinned against it. */
const NPM_CONTROL = JSON.stringify({
  ...JSON.parse(NPM_CLEAN),
  vulnerabilities: {
    [CONTROL_PAIR.package]: {
      name: CONTROL_PAIR.package,
      severity: "high",
      isDirect: true,
      via: [
        {
          source: 1,
          name: CONTROL_PAIR.package,
          dependency: CONTROL_PAIR.package,
          title: "the control advisory",
          url: `https://github.com/advisories/${CONTROL_PAIR.ghsa}`,
          severity: "high",
          range: "<4.17.21",
        },
      ],
      effects: [],
      range: "<4.17.21",
      nodes: [`node_modules/${CONTROL_PAIR.package}`],
      fixAvailable: true,
    },
  },
});
const WAIVER = {
  ghsa: GHSA,
  package: "monaco-editor/dompurify",
  scope: "prod",
  reason: "a fixture advisory; fixed by phase 3",
  expires: "2027-01-10",
  plan: "2026-12-18-fixture-plan",
  phase: 3,
};

/** Run the CLI on a repository holding `files`, with GitHub listing one high for dompurify 3.2.7. */
async function gateCli(files) {
  const spawnStub = (cmd, args, opts) => {
    if (cmd !== "git") {
      const lock = readFileSync(join(opts.cwd, "package-lock.json"), "utf8");
      return lock === CONTROL_FILES["package-lock.json"]
        ? { status: 1, stdout: NPM_CONTROL, stderr: "" }
        : { status: 0, stdout: NPM_CLEAN, stderr: "" };
    }
    if (args[0] === "rev-parse")
      return { status: 0, stdout: `${"a".repeat(40)}\n`, stderr: "" };
    const path =
      args[0] === "show"
        ? args[1].slice(args[1].indexOf(":") + 1)
        : args.at(-1);
    if (args[0] === "ls-tree")
      return {
        status: 0,
        stdout: files[path] ? `100644 blob x\t${path}\0` : "",
        stderr: "",
      };
    if (args[0] === "show")
      return { status: 0, stdout: files[path], stderr: "" };
    return { status: 128, stdout: "", stderr: `unexpected git ${args[0]}` };
  };
  const requested = [];
  const fetchStub = async (url) => {
    requested.push(url);
    const advisory = {
      ghsa_id: GHSA,
      summary: "a bundled advisory",
      severity: "high",
      withdrawn_at: null,
      published_at: PUBLISHED,
      updated_at: PUBLISHED,
      vulnerabilities: [
        {
          package: { ecosystem: "npm", name: "dompurify" },
          vulnerable_version_range: "< 3.5.0",
        },
      ],
    };
    let body = advisory;
    if (url.includes("affects="))
      body = url.includes("affects=dompurify%403.2.7") ? [advisory] : [];
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => body,
      text: async () => "",
    };
  };
  const printed = [];
  const exitCode = await main(["--no-base", "--now", NOW], {
    spawn: spawnStub,
    fetch: fetchStub,
    env: { PATH: "/bin" },
    write: (text) => printed.push(text),
  });
  return { exitCode, requested, text: printed.join("") };
}

it("fails the run on a high in the DOMPurify Monaco bundles, and passes it once waived", async () => {
  const files = { [MANIFEST_FILE]: MANIFEST, [LOCK_FILE]: LOCK };

  const unwaived = await gateCli(files);
  expect(unwaived.exitCode).toBe(EXIT.absolute);
  expect(unwaived.text).toMatch(
    new RegExp(
      `${GHSA}.*monaco-editor/dompurify.*bundled in monaco-editor 0\\.55\\.1`
    )
  );
  expect(
    unwaived.requested.filter((url) => url.includes("affects="))
  ).toHaveLength(2);

  const covered = await gateCli({
    ...files,
    [WAIVERS_FILE]: JSON.stringify([WAIVER]),
  });
  expect(covered.exitCode).toBe(EXIT.pass);
  expect(covered.text).toContain("monaco-editor/marked 14.0.0 (0 advisories");
  // The control audit is npm's alone: it adds no read of a bundled package's list.
  expect(covered.text).toContain("the audit source answers");
  expect(
    covered.requested.filter((url) => url.includes("affects="))
  ).toHaveLength(2);
});
