import path from "node:path";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { expect, it } from "vitest";
import { INERT_DOCUMENT } from "./same-origin-page";

// `sandbox` gives a document an opaque origin. Spec CI loads this document for
// its origin's localStorage and for same-origin fetches, and would lose both.
it("loads a document that next.config.mjs does not sandbox", async () => {
  const mod = (await import(
    /* @vite-ignore */ path.join(__dirname, "../../next.config.mjs")
  )) as {
    default: {
      headers: () => Promise<
        { source: string; headers: { key: string; value: string }[] }[]
      >;
    };
  };
  const rules = await mod.default.headers();
  const sandboxed = (address: string) =>
    rules.some(
      (rule) =>
        getPathMatch(rule.source, { strict: true })(address) !== false &&
        rule.headers.some(
          ({ key, value }) =>
            key === "Content-Security-Policy" && /\bsandbox\b/.test(value)
        )
    );
  expect(sandboxed("/media/brand/q-logo.png")).toBe(true);
  expect(sandboxed(INERT_DOCUMENT)).toBe(false);
});
