/**
 * The production image's build environment, and the two Dockerfiles whose pins
 * have to agree with files elsewhere in the repository.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  GENERATED,
  OPTIONAL,
  REFUSED,
  REQUIRED,
  STATED,
  buildEnvDigest,
  readBuildEnv,
} from "./deploy-build-env.mjs";

const FRONTEND = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const SCRIPT = path.join(FRONTEND, "scripts/deploy-build-env.mjs");
const dir = mkdtempSync(path.join(tmpdir(), "build-env-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const COMPLETE = [
  "BACKEND_URL=http://web:8000",
  "COORD_URL=http://coord:9870",
  "NEXT_PUBLIC_API_URL=https://api.example.test",
  "NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED=1",
  "NEXT_PUBLIC_UI_BRIDGE_REMOTE_COMMANDS=0",
].join("\n");

function run(mode, text, ...rest) {
  const file = path.join(dir, "frontend.env");
  writeFileSync(file, text);
  const out = spawnSync(process.execPath, [SCRIPT, mode, file, ...rest], {
    encoding: "utf8",
  });
  return { status: out.status, output: out.stdout + out.stderr };
}

describe("deploy-build-env", () => {
  it("accepts a file without the telemetry address", () => {
    expect(readBuildEnv(COMPLETE)).toMatchObject({
      missing: [],
      refused: [],
      malformed: [],
      unstated: [],
    });
    expect(run("check", COMPLETE).status).toBe(0);
  });

  it("warns of each absent optional name, and of no present one", () => {
    const { output } = run(
      "check",
      `${COMPLETE}\nNEXT_PUBLIC_WS_URL=wss://x.test`
    );
    const warning = /^::warning.*$/m.exec(output)?.[0] ?? "";
    for (const name of OPTIONAL)
      expect(warning.includes(name), name).toBe(name !== "NEXT_PUBLIC_WS_URL");
  });

  it.each(
    [
      "NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED",
      "NEXT_PUBLIC_UI_BRIDGE_REMOTE_COMMANDS",
    ].flatMap((name) => [
      [name, "absent", ""],
      [name, "neither 0 nor 1", `${name}=true`],
    ])
  )("refuses a file with %s %s", (name, _, line) => {
    const text = COMPLETE.replace(new RegExp(`^${name}=.*$`, "m"), line);
    const { status, output } = run("check", text);
    expect(status).toBe(1);
    expect(output).toContain(`must be stated as 0 or 1: ${name}`);
  });

  it.each(["BACKEND_URL", "COORD_URL", "NEXT_PUBLIC_API_URL"])(
    "refuses a file without %s, by name",
    (name) => {
      const text = COMPLETE.replace(
        new RegExp(`^${name}=.*$`, "m"),
        `${name}=`
      );
      const { status, output } = run("check", text);
      expect(status).toBe(1);
      expect(output).toContain(name);
    }
  );

  it("refuses a development switch", () => {
    const { status, output } = run(
      "check",
      `${COMPLETE}\nNEXT_PUBLIC_ENABLE_DEV_LOCAL_AUTH=true`
    );
    expect(status).toBe(1);
    expect(output).toContain("NEXT_PUBLIC_ENABLE_DEV_LOCAL_AUTH");
  });

  it("never prints a value, in any arm", () => {
    const secretive = `${COMPLETE}\nTELEMETRY_INGEST_UPSTREAM=CANARY\nUNKNOWN=CANARY`;
    const outputs = [
      run("check", secretive),
      run("digest", secretive),
      run("exec", secretive, "--", process.execPath, "-e", "0"),
      run("check", `${secretive}\nCANARY not an assignment`),
    ].map((result) => result.output);
    expect(outputs[0]).toContain("TELEMETRY_INGEST_UPSTREAM");
    expect(outputs.join("\n")).not.toContain("CANARY");
  });

  it("hands the command the listed names, unquoted, and nothing else", () => {
    const { status, output } = run(
      "exec",
      `${COMPLETE.replace("http://web:8000", '"http://web:8000"')}\nUNKNOWN_NAME=x`,
      "--",
      process.execPath,
      "-e",
      "console.log(process.env.BACKEND_URL, process.env.UNKNOWN_NAME); process.exit(7)"
    );
    expect(output).toContain("http://web:8000 undefined");
    expect(status).toBe(7);
  });

  it("changes the digest with a value, and not with order or unused names", () => {
    const digest = (text) => buildEnvDigest(readBuildEnv(text).env);
    const reordered = `UNKNOWN=1\n${COMPLETE.split("\n").reverse().join("\n")}`;
    expect(digest(reordered)).toBe(digest(COMPLETE));
    expect(digest(COMPLETE.replace("9870", "9871"))).not.toBe(digest(COMPLETE));
  });

  it("knows every NEXT_PUBLIC_ name the app reads", () => {
    const read = new Set();
    const scan = (file) => {
      for (const [, name] of readFileSync(file, "utf8").matchAll(
        /process\.env(?:\.|\[["'])(NEXT_PUBLIC_[A-Z0-9_]+)/g
      ))
        read.add(name);
    };
    for (const root of ["src", "config"])
      for (const entry of readdirSync(path.join(FRONTEND, root), {
        recursive: true,
      }))
        if (/\.(ts|tsx|mjs|js)$/.test(entry) && !/\.test\./.test(entry))
          scan(path.join(FRONTEND, root, entry));
    scan(path.join(FRONTEND, "next.config.mjs"));

    expect(read.has("NEXT_PUBLIC_API_URL")).toBe(true);
    const known = [
      ...REQUIRED,
      ...STATED,
      ...OPTIONAL,
      ...REFUSED,
      ...GENERATED,
    ];
    expect([...read].filter((name) => !known.includes(name))).toEqual([]);
  });
});

describe("the deploy Dockerfiles", () => {
  it("run the smoke on the browser and tsx versions the lockfile installs", () => {
    const lock = JSON.parse(
      readFileSync(path.join(FRONTEND, "package-lock.json"), "utf8")
    ).packages;
    const dockerfile = readFileSync(
      path.join(FRONTEND, "tests/spec-ci/post-deploy-smoke.Dockerfile"),
      "utf8"
    );
    const playwright = lock["node_modules/@playwright/test"].version;
    expect(dockerfile).toContain(`/playwright:v${playwright}-noble@sha256:`);
    expect(dockerfile).toContain(` @playwright/test@${playwright} `);
    expect(dockerfile).toContain(` tsx@${lock["node_modules/tsx"].version} `);
  });

  it("pin every base image by digest and name the runtime stage", () => {
    const dockerfile = readFileSync(path.join(FRONTEND, "Dockerfile"), "utf8");
    const bases = dockerfile.match(/^FROM .+$/gm);
    expect(bases).toHaveLength(2);
    for (const base of bases) expect(base).toMatch(/@sha256:[0-9a-f]{64} AS /);
    // deploy-frontend.yml finds its node image by this line.
    expect(dockerfile).toMatch(/^FROM (node:[^ ]+) AS runtime$/m);
  });
});

describe("inject-build-id.mjs", () => {
  const inject = (sha) => {
    const env = { ...process.env, WEB_COMMIT_SHA: sha };
    return execFileSync(
      process.execPath,
      [path.join(FRONTEND, "scripts/inject-build-id.mjs"), "pre"],
      { env, encoding: "utf8", stdio: "pipe" }
    );
  };

  it("refuses a WEB_COMMIT_SHA that is not a full commit", () => {
    expect(() => inject("bf5184b")).toThrow(/WEB_COMMIT_SHA/);
  });
});
