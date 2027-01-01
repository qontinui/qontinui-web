import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseRegisteredRepos } from "./registeredRepos";

/**
 * The `GET /operations/repos` interfaces against what the backend sends.
 *
 * `operations_repos_wire.json` is the real route's answer, pinned by
 * `backend/tests/test_operations_repos_list_contract.py`. That test reads
 * `types.ts` too, but a frontend-only change does not run backend CI, so this
 * one catches a property renamed or added here alone.
 */

const SRC = join(__dirname, "../../..");
const wire = JSON.parse(
  readFileSync(
    join(SRC, "../../backend/tests/fixtures/operations_repos_wire.json"),
    "utf-8"
  )
) as {
  response: { repos: Record<string, unknown>[] };
  mirror_statuses: string[];
  owner_sources: string[];
};

const TYPES = join(SRC, "components/sessions/types.ts");
const declarations = ts.createSourceFile(
  TYPES,
  readFileSync(TYPES, "utf-8"),
  ts.ScriptTarget.Latest,
  true
).statements;

function properties(name: string): { name: string; optional: boolean }[] {
  const found = declarations.find(
    (s): s is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(s) && s.name.text === name
  );
  if (!found) throw new Error(`types.ts declares no interface ${name}`);
  return found.members.map((m) => ({
    name: m.name!.getText(),
    optional: m.questionToken !== undefined,
  }));
}

function members(name: string): string[] {
  const found = declarations.find(
    (s): s is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(s) && s.name.text === name
  );
  if (!found || !ts.isUnionTypeNode(found.type)) {
    throw new Error(`types.ts declares no union ${name}`);
  }
  return found.type.types.map((t) => JSON.parse(t.getText()) as string);
}

const sorted = (names: Iterable<string>) => [...names].sort();

describe("GET /operations/repos — types.ts against the backend's answer", () => {
  it("is read by the parser", () => {
    expect(wire.response.repos.length).toBeGreaterThan(0);
    expect(parseRegisteredRepos(wire.response, "GET /repos")).toEqual(
      wire.response
    );
  });

  it("declares the properties the backend sends, no more and no fewer", () => {
    const names = (i: string) => sorted(properties(i).map((p) => p.name));
    expect(names("RegisteredReposResponse")).toEqual(
      sorted(Object.keys(wire.response))
    );
    for (const row of wire.response.repos) {
      expect(names("RegisteredRepo")).toEqual(sorted(Object.keys(row)));
    }
    // The fixture's first row carries every key of the mirror bag.
    expect(names("MirrorState")).toEqual(
      sorted(Object.keys(wire.response.repos[0]!.mirror as object))
    );
  });

  it("marks every mirror key optional, as coord omits the empty ones", () => {
    expect(properties("MirrorState").every((p) => p.optional)).toBe(true);
  });

  it("knows every status and owner source the backend can send", () => {
    expect(sorted(members("MirrorStatus"))).toEqual(
      sorted(wire.mirror_statuses)
    );
    expect(sorted(members("OwnerSource"))).toEqual(sorted(wire.owner_sources));
  });
});
