"use client";

/**
 * The one door to Monaco. `@monaco-editor/loader` fetches Monaco from
 * cdn.jsdelivr.net at a version the loader package picks, unless it is
 * configured first. This module points it at the copy
 * scripts/copy-monaco.mjs serves from web's own origin, at the version the
 * lock holds, before any editor can mount. ESLint bans importing
 * `@monaco-editor/*` or `monaco-editor` anywhere else.
 */

import { loader } from "@monaco-editor/react";
import monacoPackage from "monaco-editor/package.json";

loader.config({ paths: { vs: `/monaco/${monacoPackage.version}/vs` } });

export { default, DiffEditor, Editor, useMonaco } from "@monaco-editor/react";
export type { Monaco } from "@monaco-editor/react";
