/** Unit tests for `captured-routes.mjs`, on a temporary style-gate directory. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { capturedRoutesReport } from "./captured-routes.mjs";

let dir: string;

function write(path: string, text = "x") {
  writeFileSync(join(dir, path), text);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "captured-routes-"));
  for (const sub of ["snapshots", "frames", "diagnostics"]) {
    mkdirSync(join(dir, ".artifacts", sub), { recursive: true });
  }
  write("routes.json", '{"routes":[{"id":"library"},{"id":"login"}]}');
  write(".artifacts/snapshots/library.json");
  write(".artifacts/frames/library.png");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("capturedRoutesReport", () => {
  it("names a missing route and the reason it recorded", () => {
    write(".artifacts/diagnostics/login.failure.txt", "was on /admin/coord\n");
    expect(capturedRoutesReport(dir)).toBe(
      "**Captured routes: 1 of 2**\n\n- missing `login`: was on /admin/coord"
    );
  });

  it("counts a snapshot without a frame as missing", () => {
    write(".artifacts/snapshots/login.json");
    expect(capturedRoutesReport(dir)).toContain("1 of 2");
  });

  it("says so when a missing route recorded no reason", () => {
    expect(capturedRoutesReport(dir)).toContain("did not run");
  });

  it("reports every route captured", () => {
    write(".artifacts/snapshots/login.json");
    write(".artifacts/frames/login.png");
    expect(capturedRoutesReport(dir)).toBe("**Captured routes: 2 of 2**");
  });
});
