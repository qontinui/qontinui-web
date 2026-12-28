import path from "path";
import { expect, it } from "vitest";

// Every page sends `Referrer-Policy: strict-origin` (plan
// `2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages`,
// Phase 1, D6), so a page opened from `/login?next=…token…` sees only the
// origin as its referrer, under every analytics answer.
const FRONTEND = path.join(__dirname, "..", "..");

it("every page answers with Referrer-Policy strict-origin", async () => {
  const mod = await import(
    /* @vite-ignore */ path.join(FRONTEND, "next.config.mjs")
  );
  const config = (
    mod as {
      default: {
        headers: () => Promise<
          { source: string; headers: { key: string; value: string }[] }[]
        >;
      };
    }
  ).default;
  const entry = (await config.headers()).find((h) => h.source === "/:path*");
  expect(entry?.headers).toContainEqual({
    key: "Referrer-Policy",
    value: "strict-origin",
  });
});
