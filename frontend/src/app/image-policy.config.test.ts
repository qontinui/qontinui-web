import path from "path";
import { afterEach, expect, it, vi } from "vitest";

// Every page reports images from addresses outside the policy (coord finding
// 011694f7), and the Markdown image rule is told the same storage origins.
const FRONTEND = path.join(__dirname, "..", "..");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("every page sends the image policy, report-only, with the storage origins", async () => {
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
  vi.stubEnv("IMAGE_STORAGE_ORIGINS", "https://files.example.test");
  vi.resetModules();
  const { default: config } = (await import(
    /* @vite-ignore */ path.join(FRONTEND, "next.config.mjs")
  )) as {
    default: {
      env: Record<string, string>;
      headers: () => Promise<
        { source: string; headers: { key: string; value: string }[] }[]
      >;
    };
  };
  const headers = (await config.headers()).find(
    (h) => h.source === "/:path*"
  )!.headers;
  const policy = headers.find(
    (h) => h.key === "Content-Security-Policy-Report-Only"
  )!.value;
  expect(policy).toMatch(/^img-src 'self' /);
  expect(policy).toContain(
    " https://api.example.test https://files.example.test "
  );
  // Report-only first: nothing is blocked yet.
  expect(headers.map((h) => h.key)).not.toContain("Content-Security-Policy");
  expect(config.env.NEXT_PUBLIC_IMAGE_STORAGE_ORIGINS).toBe(
    "https://api.example.test,https://files.example.test"
  );
});
