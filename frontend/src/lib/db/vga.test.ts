import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const { clientQuery, release } = vi.hoisted(() => ({
  clientQuery: vi.fn(),
  release: vi.fn(),
}));

vi.mock("pg", () => ({
  Pool: class {
    on() {}
    async connect() {
      return { query: clientQuery, release };
    }
  },
}));

import { getVgaClient } from "./vga";

const SRC = path.resolve(__dirname, "../..");
const MIGRATION = path.resolve(
  SRC,
  "../../backend/alembic/versions/consolidation_phase1_20_tail_specialty.py"
);
const VGA_TABLES = ["vga_runs", "vga_shadow_samples", "vga_state_machines"];

function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(SRC, dir), {
    recursive: true,
    encoding: "utf8",
  })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => path.join(SRC, dir, f));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("RUNNER_DATABASE_URL", "postgresql://u:p@db.example:5432/x");
});

describe("getVgaClient", () => {
  it("points the client at the schema the VGA tables are in", async () => {
    await getVgaClient();
    expect(clientQuery.mock.calls).toEqual([
      ["SET search_path TO project, public"],
    ]);
    expect(release).not.toHaveBeenCalled();
  });

  it("releases the client when the search path cannot be set", async () => {
    clientQuery.mockRejectedValueOnce(new Error("refused"));
    await expect(getVgaClient()).rejects.toThrow("refused");
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe("the tables the VGA routes name", () => {
  it("are all created in the project schema", () => {
    const named = new Set<string>();
    for (const file of [
      ...sourceFiles("app/api/vga"),
      ...sourceFiles("lib/vga"),
    ]) {
      for (const match of readFileSync(file, "utf8").matchAll(
        /\b(?:FROM|JOIN|INTO|UPDATE)\s+((?:\w+\.)?vga_\w+)/g
      )) {
        named.add(match[1]!);
      }
    }
    // A schema-qualified name would show up here as an extra entry.
    expect([...named].sort()).toEqual(VGA_TABLES);

    const migration = readFileSync(MIGRATION, "utf8");
    for (const table of named) {
      const start = migration.search(
        new RegExp(`op\\.create_table\\(\\s*"${table}"`)
      );
      expect(start, `${table} is created in the migration`).toBeGreaterThan(-1);
      const statement = migration.slice(start).split(/\n    \)\n/)[0];
      expect(statement).toContain('schema="project"');
    }
  });
});
