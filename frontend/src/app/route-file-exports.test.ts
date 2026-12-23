// @vitest-environment node
/**
 * A Next.js app route file may export only the names Next reads from it.
 *
 * Next checks this in the types it generates under `.next/types`, which exist
 * only after a build. `next build` here ignores type errors, and CI type-checks
 * a clean checkout, so an extra export passes both and then breaks
 * `npm run type-check` on any machine that has built the app. This test reads
 * the route files themselves, so it needs no build.
 *
 * The name lists mirror `next/dist/build/webpack/plugins/next-types-plugin`.
 */

import { readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseSource } from "@/test/stripComments";

const APP_DIR = resolve(__dirname);

const SEGMENT_CONFIG = [
  "config",
  "generateStaticParams",
  "revalidate",
  "dynamic",
  "dynamicParams",
  "fetchCache",
  "preferredRegion",
  "runtime",
  "maxDuration",
];

const COMPONENT_EXPORTS = new Set([
  ...SEGMENT_CONFIG,
  "default",
  "metadata",
  "generateMetadata",
  "viewport",
  "generateViewport",
  "experimental_ppr",
]);

const ALLOWED: Readonly<Record<string, ReadonlySet<string>>> = {
  page: COMPONENT_EXPORTS,
  layout: COMPONENT_EXPORTS,
  route: new Set([
    ...SEGMENT_CONFIG,
    "GET",
    "HEAD",
    "OPTIONS",
    "POST",
    "PUT",
    "DELETE",
    "PATCH",
  ]),
};

const ROUTE_FILE = /^(page|layout|route)\.(tsx?|jsx?)$/;

/** `page`, `layout` or `route` for a file Next treats as one, else nothing. */
function routeKind(path: string): string | undefined {
  return ROUTE_FILE.exec(basename(path))?.[1];
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    ts.isBindingElement(element) ? bindingNames(element.name) : []
  );
}

/**
 * The names a module exports as VALUES. Types are erased, so Next never sees
 * them. `*` stands for `export * from`, whose names cannot be read here.
 * A local type must be re-exported as `export type { X }`: a bare `export { X }`
 * counts, because the same name may also be a value.
 */
function valueExports(path: string, text: string): string[] {
  return parseSource(path, text).statements.flatMap((statement) => {
    if (ts.isExportAssignment(statement)) return ["default"];
    if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) return [];
      const clause = statement.exportClause;
      if (!clause) return ["*"];
      if (ts.isNamespaceExport(clause)) return [clause.name.text];
      return clause.elements
        .filter((element) => !element.isTypeOnly)
        .map((element) => element.name.text);
    }
    if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      !ts.canHaveModifiers(statement)
    ) {
      return [];
    }
    const modifiers = ts.getModifiers(statement) ?? [];
    const has = (kind: ts.SyntaxKind) => modifiers.some((m) => m.kind === kind);
    if (!has(ts.SyntaxKind.ExportKeyword)) return [];
    if (has(ts.SyntaxKind.DeclareKeyword)) return [];
    if (has(ts.SyntaxKind.DefaultKeyword)) return ["default"];
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.flatMap((declaration) =>
        bindingNames(declaration.name)
      );
    }
    const { name } = statement as ts.DeclarationStatement;
    return name && ts.isIdentifier(name) ? [name.text] : [];
  });
}

function invalidExports(path: string, text: string): string[] {
  const kind = routeKind(path);
  const allowed = kind ? ALLOWED[kind] : undefined;
  if (!allowed) throw new Error(`not a route file: ${path}`);
  return valueExports(path, text).filter((name) => !allowed.has(name));
}

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    // Next does not route `_folders`, so files there are ordinary modules.
    if (entry.isDirectory()) {
      return entry.name.startsWith("_") ? [] : routeFiles(path);
    }
    return routeKind(path) ? [path] : [];
  });
}

describe("app route files export only what Next allows", () => {
  it("holds for every page, layout and route handler", () => {
    const files = routeFiles(APP_DIR);
    const offenders = files.flatMap((path) =>
      invalidExports(path, readFileSync(path, "utf8")).map(
        (name) => `${relative(APP_DIR, path).replaceAll("\\", "/")}: ${name}`
      )
    );

    // A walk that found nothing would pass vacuously.
    for (const kind of ["page", "layout", "route"]) {
      expect(files.some((path) => routeKind(path) === kind)).toBe(true);
    }
    expect(offenders).toEqual([]);
  });

  it.each([
    ["export function helper() {}", ["helper"]],
    ["export async function helper() {}", ["helper"]],
    ["export const A = 1, B = 2;", ["A", "B"]],
    ["export const { a, b: [c] } = source;", ["a", "c"]],
    ["export class Store {}", ["Store"]],
    ["export enum Mode { On }", ["Mode"]],
    ["const x = 1; export { x as helper };", ["helper"]],
    ["const X = 1; type X = typeof X; export { X };", ["X"]],
    ['export * from "./other";', ["*"]],
    ['export * as other from "./other";', ["other"]],
    ["export function GET() {}", ["GET"]],
  ])("rejects %s in a page", (source, names) => {
    expect(invalidExports("page.tsx", source)).toEqual(names);
  });

  it.each([
    "export default function Page() {}",
    "const Page = () => null; export default Page;",
    'export { default } from "@cloud/page";',
    "export const metadata = {}; export const dynamic = 'force-dynamic';",
    "export type Props = { a: string }; export interface Row { b: number }",
    'export type { Row } from "./types";',
    'export { type Row } from "./types";',
    "export declare const ambient: string;",
    "function helper() {}",
  ])("accepts %s in a page", (source) => {
    expect(invalidExports("page.tsx", source)).toEqual([]);
  });

  it("holds route handlers to their own list", () => {
    expect(
      invalidExports(
        "route.ts",
        "export function GET() {} export const runtime = 'nodejs';"
      )
    ).toEqual([]);
    expect(
      invalidExports("route.ts", "export default function h() {}")
    ).toEqual(["default"]);
  });
});
