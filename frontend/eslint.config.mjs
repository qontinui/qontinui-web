import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import qontinuiWeb from "./eslint-rules/index.mjs";
import {
  UI_BRIDGE_CONTEXT_BOUND_EXPORTS,
  UI_BRIDGE_ROOT_IMPORT_MESSAGE,
} from "./eslint-rules/ui-bridge-root-imports.mjs";

// eslint-config-next 16 scopes its "next" block (the react, react-hooks,
// import, jsx-a11y and @next/next rules) to **/*.{js,jsx,mjs,ts,tsx,mts,cts}.
// Its 15.x preset applied to every file, so the block is applied to .cjs as
// well, or the scripts/prod-probes/*.cjs files lint:config covers lose 26 of
// their rules. The copy goes first, ahead of next/core-web-vitals as the
// "next" block itself is, so that block still raises no-html-link-for-pages
// and no-sync-scripts to error for .cjs too. Plan
// 2026-12-07-qontinui-web-moves-to-next-16-before-next-15-security-support-ends,
// Phase 2 (D5: the same files with the same rules).
const nextBlock = nextVitals.find((config) => config.name === "next");
if (!nextBlock) {
  throw new Error(
    'eslint-config-next/core-web-vitals no longer has a block named "next"; ' +
      "re-check which of its rules reach the .cjs files"
  );
}

// Restricted imports. Flat config REPLACES a rule's options rather than merging
// them, so every entry that sets one of these two rules lists all that applies.
//
// @qontinui/ui-bridge: see the entry that uses it, below.
const UI_BRIDGE_ROOT_RESTRICTION = {
  name: "@qontinui/ui-bridge",
  // Every context-bound export of the `/react` entry, partitioned
  // against the installed package by
  // eslint-rules/ui-bridge-root-imports.test.mjs so a ui-bridge
  // bump cannot add an unlisted context hook.
  importNames: UI_BRIDGE_CONTEXT_BOUND_EXPORTS,
  message: UI_BRIDGE_ROOT_IMPORT_MESSAGE,
};
// @monaco-editor/react and @monaco-editor/loader, imported directly, load Monaco
// from cdn.jsdelivr.net; monaco-editor itself bundles a second copy. Every
// subpath of the three is covered. `require()` is @typescript-eslint's to refuse.
const MONACO_IMPORT_MESSAGE =
  "import from @/components/ui/code-editor so the editor loads from web's origin";
const MONACO_RESTRICTION = {
  regex: "^(@monaco-editor|monaco-editor)(/|$)",
  message: MONACO_IMPORT_MESSAGE,
};
// ESLint 9's no-restricted-imports does not see `import()`, which is how
// next/dynamic loads an editor. The second selector is a template literal;
// \u002F is a slash, which esquery would read as the end of the regex.
const MONACO_DYNAMIC_IMPORT_RESTRICTIONS = [
  "ImportExpression[source.value=/^@?monaco-editor(\\u002F|$)/]",
  "ImportExpression[source.quasis.0.value.raw=/^@?monaco-editor(\\u002F|$)/]",
].map((selector) => ({ selector, message: MONACO_IMPORT_MESSAGE }));
// react-markdown, imported directly, renders images from any address in text
// that models and outsiders wrote. The shared component holds the image rule.
const MARKDOWN_IMPORT_MESSAGE =
  "render Markdown with <Markdown> from @/components/markdown/Markdown, which decides which images may load";
const MARKDOWN_RESTRICTION = {
  regex: "^react-markdown(/|$)",
  message: MARKDOWN_IMPORT_MESSAGE,
};
const DYNAMIC_IMPORT_RESTRICTIONS = [
  ...MONACO_DYNAMIC_IMPORT_RESTRICTIONS,
  ...[
    "ImportExpression[source.value=/^react-markdown(\\u002F|$)/]",
    "ImportExpression[source.quasis.0.value.raw=/^react-markdown(\\u002F|$)/]",
  ].map((selector) => ({ selector, message: MARKDOWN_IMPORT_MESSAGE })),
];

const eslintConfig = [
  { ...nextBlock, name: "next/cjs", files: ["**/*.cjs"] },
  ...nextVitals,
  ...nextTs,
  // The rules eslint-config-next 16's presets enable that its 15.x presets did
  // not, each set to off. On today's tree that leaves the lint verdict what it
  // was on 15.5.9; the upgraded plugins can still judge new code differently
  // under the rule ids both versions share. Adopting one of these rules is a
  // decision of its own. Plan
  // 2026-12-07-qontinui-web-moves-to-next-16-before-next-15-security-support-ends,
  // Phase 2 (D5).
  {
    rules: {
      "react-hooks/config": "off",
      "react-hooks/error-boundaries": "off",
      "react-hooks/gating": "off",
      "react-hooks/globals": "off",
      "react-hooks/immutability": "off",
      "react-hooks/incompatible-library": "off",
      "react-hooks/preserve-manual-memoization": "off",
      "react-hooks/purity": "off",
      "react-hooks/refs": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/set-state-in-render": "off",
      "react-hooks/static-components": "off",
      "react-hooks/unsupported-syntax": "off",
      "react-hooks/use-memo": "off",
      "@next/next/no-location-assign-relative-destination": "off",
    },
  },
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "out/**",
      "build/**",
      "next-env.d.ts",
      "eslint-rules/**/*.test.mjs",
    ],
  },
  {
    plugins: {
      "@qontinui-web": qontinuiWeb,
    },
    rules: {
      // Allow unused variables prefixed with underscore
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      // Prefer structured logger over console.* — use createLogger() from @/lib/logger
      "no-console": ["warn", { allow: ["warn", "error"] }],
      // Phase 0 of the production-safe UI Bridge work
      // (plans/2026-05-28-production-safe-ui-bridge-design.md §4.4).
      // Promoted to `error` after the call-site migration sweep:
      // destructive-named onClick/onSubmit handlers must sit inside a
      // <DestructiveButton> (or an allowed gating wrapper) so that
      // synthetic clicks from UI Bridge / programmatic dispatch are
      // blocked. Genuine false positives (dialog openers / cancel buttons
      // / undoable UI ops) are silenced with an inline disable comment
      // that carries a rationale.
      "@qontinui-web/no-unwrapped-destructive-handler": "error",
      // Phase 0 of §4.6 (sensitive-data redaction). Sensitive-named
      // form inputs (token / secret / API key / OTP / connection string
      // / card-number) must carry data-bridge-redact="true" — either
      // directly OR on a JSX ancestor (e.g. the enclosing <form>) — so
      // the @qontinui/ui-bridge SDK's snapshot pipeline redacts the
      // value. Native <input type="password"> is exempt (SDK redacts
      // those unconditionally). Genuine false positives (search field
      // with "token" in its placeholder etc.) are silenced with an
      // inline disable comment carrying a one-sentence rationale.
      "@qontinui-web/no-unredacted-sensitive-input": "error",
    },
  },
  {
    // Phase 4 step 3 of
    // plans/2026-08-16-coord-console-ui-unification-pipeline-style.md — the
    // one mechanical rule that stops Family B (a bordered, padded card per
    // record) from growing back into the coord console after Phase 3 migrated
    // 29 routes off it. The rule keys on the RENDERED SHAPE, not on `<Card>`:
    // the instance that motivated it was a raw <div> that never mentioned
    // Card.
    //
    // The SCOPE lives in the rule, which short-circuits on any filename
    // outside `admin/coord/**`. So this entry being repo-wide buys nothing —
    // move a console file out of that tree and the guard goes with it. It
    // carries no `files:` glob only so the scope has ONE definition rather
    // than two that can drift apart; widening coverage means editing `SCOPE`
    // in `no-fat-record-card.mjs`, not this block.
    rules: {
      "@qontinui-web/no-fat-record-card": "error",
    },
  },
  {
    // Phase A5 of
    // plans/2026-09-20-the-published-product-works-without-knowing-a-development-environment-exists.md
    // (defect 5): a loopback dev-stack URL (localhost:8000, :9875, …) as a
    // `||` / `??` fallback or a default value. PR #1550 removed every such
    // site and put the dev defaults in ONE resolver
    // (src/lib/errors/endpoint-unresolved.ts); this is the ratchet that keeps
    // the class from regrowing. The port list is the fleet-noun vocabulary's
    // (pinned by ../fleet-nouns.pin.toml, asserted by the rule's vocabulary
    // test). SCOPE (test files out, the resolver files exempt by exact path)
    // lives in the rule, so there is one definition of it.
    rules: {
      "@qontinui-web/no-dev-stack-fallback": "error",
    },
  },
  {
    // @qontinui/ui-bridge ships its root entry and its `/react` entry as
    // SEPARATE bundles (tsup `splitting: false`), and each carries its own copy
    // of `UIBridgeContext`. The app's provider is mounted from `/react`
    // (src/lib/ui-bridge/provider.tsx), so a context hook imported from the
    // package ROOT reads a different, never-provided context: it sees no
    // bridge and its registration is silently inert. Five components did
    // exactly that until this rule (finding fa4018f4). Import the context
    // hooks from "@qontinui/ui-bridge/react".
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [UI_BRIDGE_ROOT_RESTRICTION],
          patterns: [MONACO_RESTRICTION, MARKDOWN_RESTRICTION],
        },
      ],
    },
  },
  {
    rules: {
      "no-restricted-syntax": ["error", ...DYNAMIC_IMPORT_RESTRICTIONS],
    },
  },
  {
    // The one module that may import Monaco's packages: it points the
    // loader at web's own copy first.
    files: ["src/components/ui/code-editor.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [UI_BRIDGE_ROOT_RESTRICTION],
          patterns: [MARKDOWN_RESTRICTION],
        },
      ],
    },
  },
  {
    // The one module that may import react-markdown: it applies the image rule.
    files: ["src/components/markdown/Markdown.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [UI_BRIDGE_ROOT_RESTRICTION],
          patterns: [MONACO_RESTRICTION],
        },
      ],
    },
  },
  {
    // CommonJS scripts (scripts/prod-probes/*.cjs): `require()` IS the import
    // syntax there, so the TS "no require imports" rule does not apply.
    files: ["**/*.cjs"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    // API clients under `src/lib/api/` must go through `httpClient` (see
    // `@/services/service-factory`), never a bare `fetch`. A bare fetch sends
    // no `Authorization: Bearer` header, so in prod (Cognito bearer auth) the
    // request 401s — that is how the Workflows list came to render the literal
    // string `UNAUTHORIZED`. `httpClient.fetch` attaches the bearer, the CSRF
    // token and the shared 401-refresh / session-expiry handling.
    files: ["src/lib/api/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...DYNAMIC_IMPORT_RESTRICTIONS,
        {
          selector: "CallExpression[callee.name='fetch']",
          message:
            "Bare fetch() is banned in src/lib/api/ — it sends no Bearer token and 401s in prod. Use httpClient.fetch() from @/services/service-factory.",
        },
        {
          selector: "MemberExpression[object.name='window'][property.name='fetch']",
          message:
            "Bare window.fetch is banned in src/lib/api/ — use httpClient.fetch() from @/services/service-factory.",
        },
      ],
    },
  },
];

export default eslintConfig;
