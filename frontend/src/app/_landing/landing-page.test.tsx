import fs from "fs";
import path from "path";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));

import { LandingPage } from "./landing-page";
import { withheldWordsIn } from "./withheld-terms";

const APP_DIR = path.resolve(__dirname, "..");

/** True when `href` names a page under src/app, route groups ("(name)") ignored. */
function routeExists(href: string): boolean {
  const want = href.split(/[?#]/)[0].split("/").filter(Boolean);
  const walk = (dir: string, rest: string[]): boolean => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    if (rest.length === 0 && entries.some((e) => e.isFile() && /^page\.(tsx|ts|jsx|js)$/.test(e.name))) return true;
    return entries.some((e) => {
      if (!e.isDirectory()) return false;
      if (/^\(.+\)$/.test(e.name)) return walk(path.join(dir, e.name), rest);
      return rest.length > 0 && e.name === rest[0] && walk(path.join(dir, e.name), rest.slice(1));
    });
  };
  return walk(APP_DIR, want);
}

beforeEach(() => {
  render(<LandingPage />);
});

// Acceptance criteria of plan 2026-12-08-qontinui-io-landing-page-shows-the-factorys-built-products.
describe("the landing page at /", () => {
  it("AC-1: says what Qontinui does and carries every section", () => {
    expect(
      screen.getByRole("heading", { level: 1, name: "We build software with a factory of AI agents." })
    ).toBeInTheDocument();
    for (const id of ["portofino", "b2b", "method", "contact"]) {
      expect(document.getElementById(id)).not.toBeNull();
    }
    expect(screen.getByRole("heading", { level: 2, name: "Portofino Pizzeria" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "B2B trade portal" })).toBeInTheDocument();
  });

  it("AC-5: every link resolves to an app route, an anchor on this page, mail, or an https site", () => {
    const hrefs = Array.from(document.querySelectorAll("a[href]")).map((a) => a.getAttribute("href") ?? "");
    expect(hrefs.length).toBeGreaterThan(10);
    const broken = hrefs.filter((href) => {
      if (href.startsWith("#")) return document.getElementById(href.slice(1)) === null;
      if (href.startsWith("/")) return !routeExists(href);
      if (href.startsWith("mailto:")) return !href.startsWith("mailto:contact@qontinui.com");
      return !href.startsWith("https://");
    });
    expect(broken).toEqual([]);
    // The product pages the old landing linked to stay reachable from this one, and an existing user
    // still signs in from `/` through the same dialog.
    for (const route of ["/how-it-works", "/runner", "/runner/download", "/docs"]) {
      expect(hrefs).toContain(route);
    }
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("AC-5: the route check itself can fail", () => {
    expect(routeExists("/how-it-works")).toBe(true);
    expect(routeExists("/no-such-page-here")).toBe(false);
  });

  it("AC-6: shows no cost figure, no hours-saved claim, no demo-login promise, and no withheld word", () => {
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/hours saved|\$\s?\d|€\s?\d|\d\s?€/i);
    expect(text).not.toMatch(/demo login|send (you )?a login|log-?in details/i);
    expect(withheldWordsIn(text)).toEqual([]);
    expect(text).toMatch(/Ask us for a walkthrough/);
  });

  it("imports only components from client modules, so no value turns into a client reference on the server", () => {
    // A Server Component that imports a plain value from a "use client" module receives a client
    // reference, not the value: a mailto href once rendered as `mailto:function() { throw ... }`.
    const offenders: string[] = [];
    for (const file of ["landing-page.tsx", "../page.tsx"]) {
      const source = fs.readFileSync(path.join(__dirname, file), "utf8");
      if (source.trimStart().startsWith('"use client"')) continue;
      for (const m of source.matchAll(/import\s+\{([^}]+)\}\s+from\s+"(\.[^"]+)"/g)) {
        const target = path.resolve(path.dirname(path.join(__dirname, file)), m[2] as string);
        const candidates = [`${target}.tsx`, `${target}.ts`];
        const resolved = candidates.find((c) => fs.existsSync(c));
        if (!resolved || !fs.readFileSync(resolved, "utf8").trimStart().startsWith('"use client"')) continue;
        for (const name of (m[1] as string).split(",").map((s) => s.trim().replace(/^type\s+/, ""))) {
          if (name && !/^[A-Z]/.test(name)) offenders.push(`${file}: ${name} from ${m[2]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("states the source and as-of date of its numbers", () => {
    expect(document.body.textContent).toMatch(/Sources, as of 8 Dec 2026/);
  });
});
