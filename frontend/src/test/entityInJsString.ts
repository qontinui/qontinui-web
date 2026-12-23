/**
 * entityInJsString — finds an HTML entity written into a JavaScript string
 * (plan `2026-12-14-docs-pages-show-a-literal-apos-entity-written-into-js-strings`).
 *
 * React renders a JavaScript string exactly as written. JSX decodes entities
 * only in JSX text and in JSX attribute strings, so `["won&apos;t"]` puts the
 * six characters `&apos;` on the page. A mass lint fix once wrote thirteen of
 * them; this scan is what stops the next one. Write the character itself.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { SRC_DIR, modulesUnder, parseModule } from "./costRenderScan";

const HTML_ENTITY =
  /&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6});/;

export interface EntityHit {
  /** 1-based line of the entity itself, not of the literal that holds it. */
  readonly line: number;
  /** That source line, trimmed. */
  readonly text: string;
}

/** Modules that write entities on purpose, each with its reason. */
export const ENTITY_SCAN_EXEMPT: ReadonlyMap<string, string> = new Map([
  [
    "app/api/grounding-isolated/route.ts",
    "HTML escaper: builds an HTML document, so its replacements are entities",
  ],
  [
    "lib/image-slots/svg-allowlist.ts",
    "SVG escaper: serializes markup, so its replacements are entities",
  ],
  [
    "services/workflow-dependency-analyzer.ts",
    "HTML escaper: builds an HTML report, so its replacements are entities",
  ],
]);

function isStringPart(node: ts.Node): boolean {
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  );
}

/** Every JavaScript string literal in one module that holds an HTML entity. */
export function findEntityInJsStrings(file: string, text: string): EntityHit[] {
  // A literal's source is part of the module's, so a module without an entity
  // has no hit, and most of `src/` is never parsed.
  if (!HTML_ENTITY.test(text)) return [];
  const source = parseModule(file, text);
  const lines = text.split(/\r?\n/);
  const hits: EntityHit[] = [];
  const visit = (node: ts.Node): void => {
    // A JSX attribute's own string is decoded by JSX; `b={"…"}` is not, and its
    // literal's parent is the JsxExpression.
    if (isStringPart(node) && !ts.isJsxAttribute(node.parent)) {
      const start = node.getStart(source);
      const match = HTML_ENTITY.exec(text.slice(start, node.end));
      if (match) {
        const { line } = source.getLineAndCharacterOfPosition(
          start + match.index
        );
        hits.push({ line: line + 1, text: (lines[line] ?? "").trim() });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

/** A module's source, by its path relative to `src/`. */
export function readSrcModule(file: string): string {
  return readFileSync(join(SRC_DIR, file), "utf8");
}

/**
 * Every non-test module under `src/` except `src/test/`, exempt ones included.
 * `modulesUnder` walks directories only, so files directly in `src/` are added
 * here.
 */
export function entityScanScope(): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(SRC_DIR, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name !== "test") modulesUnder(entry.name, files);
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.(test|spec)\.tsx?$/.test(entry.name)
    ) {
      files.push(entry.name);
    }
  }
  return files.filter((file) => !file.endsWith(".d.ts")).sort();
}
