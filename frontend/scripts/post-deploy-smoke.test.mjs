/**
 * post-deploy-smoke.sh, run for real with stand-in `curl`, `docker` and `sleep`.
 *
 * Its exit 1 rolls production back, so each case asks which answers may lead
 * there.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "post-deploy-smoke.sh"
);
// On Windows a bare `bash` can be WSL's launcher, which cannot see this checkout.
const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
const BASH =
  process.platform === "win32" && existsSync(GIT_BASH) ? GIT_BASH : "bash";
const SHA = "a".repeat(40);
const MARKER = `{"composed": true, "webCommitSha": "${SHA}"}`;

// Each command takes its answers, in order, from a file with one per line; the
// last answer repeats. `-` is a failed request. A docker answer is
// `<exit code> <last line of stdout>`.
const STUBS = `
answer() {
  local count=0 lines
  [ ! -e "$STUB_DIR/$1.n" ] || read -r count < "$STUB_DIR/$1.n"
  echo $((count + 1)) > "$STUB_DIR/$1.n"
  mapfile -t lines < "$STUB_DIR/$1"
  [ "$count" -lt "\${#lines[@]}" ] || count=$((\${#lines[@]} - 1))
  echo "\${lines[$count]}"
}
curl() {
  local url="\${@: -1}" name body
  case "$url" in
    */api/health) name=health ;;
    */composed-build.json) name=marker ;;
    https://site.test/api/v1/health/ready) name=ready ;;
    https://api.test/api/v1/health/ready) name=direct ;;
  esac
  body=$(answer "$name")
  [ "$body" != - ] || return 22
  echo "$body"
}
docker() {
  echo "$*" >> "$STUB_DIR/docker.log"
  [ "$1" = run ] || return 0
  local name=public line
  case "$*" in *authed*) name=authed ;; esac
  line=$(answer "$name")
  echo "\${line#* }"
  return "\${line%% *}"
}
sleep() { :; }
export -f answer curl docker sleep
bash "$SCRIPT"
`;

let dir;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "smoke-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const CLEAN = "0 SMOKE-RESULT clean";
const FINDING = "1 SMOKE-RESULT finding";
const HARNESS = "2 SMOKE-RESULT harness";

function smoke(answers = {}, env = {}) {
  const all = {
    health: [`{"status":"ok","buildId":"${SHA}"}`],
    marker: [MARKER],
    ready: ["{}"],
    direct: ["-"],
    public: [CLEAN],
    authed: [CLEAN],
    ...answers,
  };
  for (const [name, lines] of Object.entries(all))
    writeFileSync(path.join(dir, name), `${lines.join("\n")}\n`);
  const posix = (file) => file.replaceAll("\\", "/");
  const result = path.join(dir, "result");
  writeFileSync(result, "");
  const out = spawnSync(BASH, ["-c", STUBS], {
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_ACTIONS: "",
      STUB_DIR: posix(dir),
      SCRIPT: posix(SCRIPT),
      SMOKE_BASE_URL: "https://site.test",
      PROD_API_BASE: "https://api.test",
      SMOKE_EXPECT_SHA: SHA,
      SMOKE_CREDENTIALS_FILE: "",
      SMOKE_RESULT_FILE: posix(result),
      ...env,
    },
  });
  const runs = readIfThere("docker.log")
    .split("\n")
    .filter((line) => line.startsWith("run ")).length;
  return {
    status: out.status,
    stdout: out.stdout,
    stderr: out.stderr,
    recorded: readFileSync(result, "utf8"),
    runs,
  };
}

function readIfThere(name) {
  const file = path.join(dir, name);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

// Each case starts bash; the longest one makes sixty requests.
describe("post-deploy-smoke.sh", { timeout: 60_000 }, () => {
  it("passes a clean site, naming the skipped signed-in smoke", () => {
    const { status, recorded, runs } = smoke();
    expect(status).toBe(0);
    expect(recorded).toBe("build=expected\npublic=clean\nauthed=skipped\n");
    expect(runs).toBe(1);
  });

  it("answers 3 for an origin serving another commit", () => {
    const { status, runs } = smoke({ health: ['{"buildId":"other"}'] });
    expect(status).toBe(3);
    expect(runs).toBe(0);
  });

  describe("the composed marker", () => {
    it("is fetched again after a failed request", () => {
      expect(smoke({ marker: ["-", "-", MARKER] }).status).toBe(0);
    });

    it.each([
      ["never answered", "-"],
      ["answered by something that is not the marker", "<html>busy</html>"],
    ])("%s is not a finding", (_, answer) => {
      const { status, recorded } = smoke({ marker: [answer] });
      expect(status).toBe(2);
      expect(recorded).toContain("public=harness");
    });

    it.each([
      ["not composed", `{"composed": false, "webCommitSha": "${SHA}"}`],
      ["another commit", '{"composed": true, "webCommitSha": "b"}'],
    ])("readable and %s is a finding", (_, answer) => {
      const { status, recorded } = smoke({ marker: [answer] });
      expect(status).toBe(1);
      expect(recorded).toContain("public=finding");
    });
  });

  describe("a finding", () => {
    it("that repeats once the backend is ready is a finding", () => {
      const { status, recorded, runs } = smoke({ public: [FINDING] });
      expect(status).toBe(1);
      expect(recorded).toContain("public=finding");
      expect(runs).toBe(2);
    });

    it("that does not repeat is clean, and says so", () => {
      const { status, recorded } = smoke({ public: [FINDING, CLEAN] });
      expect(status).toBe(0);
      expect(recorded).toContain("not_repeated=public\npublic=clean");
    });

    it("waits for three ready answers in a row", () => {
      const { status } = smoke({
        ready: ["{}", "-", "{}", "{}", "-", "{}"],
        public: [FINDING, CLEAN],
      });
      expect(status).toBe(0);
      expect(readIfThere("ready.n").trim()).toBe("8");
    });

    it("while the backend never gets ready is no finding, and not a pass", () => {
      const { status, recorded, runs } = smoke({
        ready: ["-"],
        public: [FINDING],
      });
      expect(status).toBe(2);
      expect(recorded).toContain("public=harness");
      expect(runs).toBe(1);
    });
  });

  // A build whose own route to the backend is broken: deploy.sh cannot see it.
  describe("a finding while only the site cannot reach the backend", () => {
    it("is a finding when it repeats, without waiting out the clock", () => {
      const { status, recorded, runs } = smoke({
        ready: ["-"],
        direct: ["{}"],
        public: [FINDING],
      });
      expect(status).toBe(1);
      expect(recorded).toContain("public=finding");
      expect(runs).toBe(2);
      expect(readIfThere("ready.n").trim()).toBe("6");
    });

    it("is clean when it does not repeat", () => {
      const { status } = smoke({
        ready: ["-"],
        direct: ["{}"],
        public: [FINDING, CLEAN],
      });
      expect(status).toBe(0);
    });

    it("needs the backend up six rounds in a row, not now and then", () => {
      const { status } = smoke({
        ready: ["-"],
        direct: ["{}", "{}", "{}", "{}", "{}", "-", "{}"],
        public: [FINDING],
      });
      expect(status).toBe(1);
      expect(readIfThere("direct.n").trim()).toBe("12");
    });
  });

  it("builds and runs the browser image under the caller's name", () => {
    smoke({}, { SMOKE_IMAGE: "smoke:mine" });
    const calls = readIfThere("docker.log").trim().split("\n");
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call).toContain("smoke:mine");
  });

  it.each([
    ["a script that failed to import", "1 "],
    ["a finding code with a clean marker", "1 SMOKE-RESULT clean"],
    ["a clean code with no marker", "0 "],
    ["a killed container", "137 SMOKE-RESULT finding"],
    ["a smoke that could not say", HARNESS],
  ])("%s is harness, never a finding", (_, answer) => {
    const { status, recorded } = smoke({ public: [answer] });
    expect(status).toBe(2);
    expect(recorded).toContain("public=harness");
  });

  describe("the signed-in smoke", () => {
    const withLogin = (answers, env) => {
      const file = path.join(dir, "login");
      writeFileSync(
        file,
        'QONTINUI_TEST_AUTO_LOGIN_EMAIL=bot@x.test\nQONTINUI_TEST_AUTO_LOGIN_PASSWORD="pa%ss"\n'
      );
      return smoke(answers, {
        SMOKE_CREDENTIALS_FILE: file.replaceAll("\\", "/"),
        ...env,
      });
    };

    it("has its own confirmation, and its finding counts", () => {
      const { status, recorded } = withLogin({ authed: [FINDING] });
      expect(status).toBe(1);
      expect(recorded).toContain("public=clean\nauthed=finding");
    });

    it("masks both credentials before it uses them, in a workflow only", () => {
      const { stdout } = withLogin({}, { GITHUB_ACTIONS: "true" });
      const used = stdout.indexOf("signed-in pages on");
      expect(used).toBeGreaterThan(0);
      for (const mask of [
        "::add-mask::bot@x.test\n",
        "::add-mask::pa%25ss\n",
      ]) {
        expect(stdout).toContain(mask);
        expect(stdout.indexOf(mask)).toBeLessThan(used);
      }
      const byHand = withLogin({});
      expect(byHand.stdout + byHand.stderr).not.toMatch(/bot@x|pa%/);
    });
  });
});
