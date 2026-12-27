/**
 * Remove comments from TypeScript/JavaScript source by PARSING it, for the
 * source-census tests that search code and must ignore prose.
 *
 * A regular expression cannot do this. `/*` inside a `//` comment or a string
 * opens a phantom block that hides live code up to the next `*\/`, so a census
 * asserting absence passes over a live reference. The compiler knows which
 * characters are comments, so no other code is dropped.
 */

import { extname } from "node:path";
import ts from "typescript";

const SCRIPT_KINDS: Readonly<Record<string, ts.ScriptKind>> = {
  ".ts": ts.ScriptKind.TS,
  ".mts": ts.ScriptKind.TS,
  ".cts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".js": ts.ScriptKind.JS,
  ".mjs": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
};

const printer = ts.createPrinter({ removeComments: true });

/** Parse a module, choosing the grammar from its extension. */
export function parseSource(path: string, text: string): ts.SourceFile {
  const kind = SCRIPT_KINDS[extname(path)];
  if (kind === undefined) {
    throw new Error(`parseSource: no script kind for ${path}`);
  }
  // Parent links are required: without them the printer cannot reach a
  // literal's original text, so it re-quotes strings and escapes non-ASCII.
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
}

/**
 * `text` without its comments. Every string, template and regex literal is
 * kept byte for byte, but the LAYOUT is the printer's: search the result for
 * needles, never for line numbers or offsets. Two more printer habits: a
 * leading `/*!` comment is kept, and `1_000` prints as `1000`. JSON has no
 * comments and is returned unchanged.
 *
 * Throws on a syntax error, because the printer drops text it could not parse
 * and an absence census would then pass over it.
 */
export function stripComments(path: string, text: string): string {
  if (extname(path) === ".json") return text;
  const sourceFile = parseSource(path, text);
  // `parseDiagnostics` is on every parsed file but not in the public types.
  const { parseDiagnostics } = sourceFile as ts.SourceFile & {
    parseDiagnostics: readonly ts.Diagnostic[];
  };
  if (parseDiagnostics.length > 0) {
    const [first] = parseDiagnostics;
    throw new Error(
      `stripComments: ${path} does not parse: ` +
        ts.flattenDiagnosticMessageText(first!.messageText, " ")
    );
  }
  return printer.printFile(sourceFile);
}

/**
 * Whether the code of a module, comments aside, contains `needle`. Only a file
 * whose raw text contains it is parsed, so a walk of the whole tree is cheap.
 * `needle` must sit inside one token: the printer may re-space between tokens.
 */
export function codeIncludes(
  path: string,
  text: string,
  needle: string
): boolean {
  return text.includes(needle) && stripComments(path, text).includes(needle);
}
