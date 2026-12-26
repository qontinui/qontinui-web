// @vitest-environment node
/**
 * No query sets its own number of repetitions. A `retry` on one query overrides
 * the shared rule (`./query-retry`), and a number asks again whatever failed,
 * so a request the HTTP client already repeated would be multiplied by it. A
 * query turns repetition off with `retry: false`, or passes a function that
 * asks the shared rule first.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseSource } from "@/test/stripComments";

const SRC_DIR = resolve(__dirname, "../..");

/** Every value `node` can take, looking through wrappers, branches and consts. */
function values(node: ts.Expression, source: ts.SourceFile): ts.Expression[] {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return values(node.expression, source);
  }
  if (ts.isConditionalExpression(node)) {
    return [
      ...values(node.whenTrue, source),
      ...values(node.whenFalse, source),
    ];
  }
  if (ts.isIdentifier(node)) {
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const { name, initializer } of statement.declarationList
        .declarations) {
        if (
          ts.isIdentifier(name) &&
          name.text === node.text &&
          initializer &&
          !ts.isIdentifier(initializer)
        ) {
          return values(initializer, source);
        }
      }
    }
  }
  return [node];
}

/** The lines on which `text` gives a `retry` property a positive number. */
function numericRetries(path: string, text: string): number[] {
  const source = parseSource(path, text);
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    const set = ts.isPropertyAssignment(node)
      ? node.initializer
      : ts.isShorthandPropertyAssignment(node)
        ? node.name
        : null;
    if (
      set !== null &&
      (node as ts.ObjectLiteralElementLike).name?.getText(source) === "retry" &&
      values(set, source).some((v) => ts.isNumericLiteral(v) && +v.text > 0)
    ) {
      lines.push(
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

describe("queries leave the number of repetitions to the shared rule", () => {
  it("no file under src/ sets a positive numeric retry", () => {
    const candidates = sourceFiles(SRC_DIR)
      .map((path) => ({ path, text: readFileSync(path, "utf8") }))
      .filter(({ text }) => /\bretry\b/.test(text));
    // A walk that found nothing would pass vacuously.
    expect(candidates.length).toBeGreaterThan(20);
    expect(
      candidates.flatMap(({ path, text }) =>
        numericRetries(path, text).map(
          (line) => `${relative(SRC_DIR, path).replaceAll("\\", "/")}:${line}`
        )
      )
    ).toEqual([]);
  });

  it.each([
    ["useQuery({ queryKey: k, retry: 1 })", [1]],
    ["useQuery({ retry: fast ? false : 2 })", [1]],
    ["const RETRIES = 3;\nuseQuery({ retry: RETRIES })", [2]],
    ["const retry = 3;\nuseQuery({ retry })", [2]],
    ["useQuery({ retry: false })", []],
    ["useQuery({ retry: 0 })", []],
    ["useQuery({ retry: retryQuery, retryDelay: 1000 })", []],
  ])("reads %j", (text, lines) => {
    expect(numericRetries("sample.tsx", text)).toEqual(lines);
  });
});
