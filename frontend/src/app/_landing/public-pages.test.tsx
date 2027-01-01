import fs from "fs";
import path from "path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));

import { appPageModules } from "@/test/appRoutes";
import MarketingLayout from "../(marketing)/layout";
import PrivacyPage from "../(marketing)/privacy/page";
import TermsPage from "../(marketing)/terms/page";
import { COMPANY } from "./company";
import { CONTACT_EMAIL } from "./contact";
import { ImpressumPage } from "./impressum-page";
import { LandingPage } from "./landing-page";
import { PlayPage } from "./play/play-page";
import { SignupPage } from "./signup/signup-page";
import { withheldWordsIn } from "./withheld-terms";
import { WorkPage } from "./work-page";

const SRC = path.resolve(__dirname, "..", "..");
const ROUTES = appPageModules(SRC);

const html = (page: ReactElement): HTMLElement => {
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(page);
  return el;
};
/** The pages in the landing look, and the one other page they link into by anchor. */
const PAGES: Record<string, HTMLElement> = {
  "/": html(<LandingPage />),
  "/work": html(<WorkPage />),
  "/play": html(<PlayPage />),
  "/signup": html(<SignupPage />),
};
const IMPRESSUM = html(<ImpressumPage />);
const ANCHORED: Record<string, HTMLElement> = {
  ...PAGES,
  "/privacy": html(<PrivacyPage />),
};

/** Why `href`, found on `page`, leads nowhere; null when it leads somewhere. */
function whyBroken(href: string, page: string): string | null {
  if (href.startsWith("https://")) return null;
  if (href.startsWith("mailto:")) {
    return href.startsWith(`mailto:${CONTACT_EMAIL}`)
      ? null
      : "not our address";
  }
  const [route = "", anchor] = (
    href.startsWith("#") ? page + href : href
  ).split("#");
  if (!ROUTES.has(route)) return "no such page";
  if (anchor === undefined) return null;
  const target = ANCHORED[route];
  if (!target) return "an anchor on a page this test does not know";
  return target.querySelector(`[id="${anchor}"]`)
    ? null
    : "no such place on that page";
}

describe.each(Object.entries(PAGES))("the public page %s", (route, page) => {
  const hrefs = [...page.querySelectorAll("a[href]")].map(
    (a) => a.getAttribute("href") ?? ""
  );

  it("has only links that lead somewhere", () => {
    expect(hrefs.length).toBeGreaterThan(10);
    expect(
      hrefs
        .map((href) => [href, whyBroken(href, route)])
        .filter(([, why]) => why)
    ).toEqual([]);
  });

  it("still leads to the product's own pages", () => {
    for (const known of [
      "/",
      "/work",
      "/how-it-works",
      "/impressum",
      "/privacy",
      "/terms",
    ]) {
      expect(hrefs).toContain(known);
    }
    // The documentation and the runner are not what a customer comes for (operator, 2026-12-27).
    expect(hrefs.filter((href) => /^\/(docs|runner)/.test(href))).toEqual([]);
  });

  it("says which company is behind it, and where", () => {
    for (const fact of [
      COMPANY.name,
      COMPANY.street,
      `${COMPANY.postcode} ${COMPANY.city}`,
    ]) {
      expect(page.textContent).toContain(fact);
    }
  });

  it("names no customer that asked not to be named", () => {
    expect(withheldWordsIn(page.textContent ?? "")).toEqual([]);
  });

  it("carries every element its Spec CI spec looks for", () => {
    const id = route === "/" ? "marketing-home" : route.slice(1);
    const spec = JSON.parse(
      fs.readFileSync(
        path.join(
          SRC,
          "..",
          "specs",
          "pages",
          id,
          "state-machine.derived.json"
        ),
        "utf8"
      )
    ) as {
      states: { assertions: { target: { criteria: { id: string } } }[] }[];
    };
    const wanted = spec.states.flatMap(({ assertions }) =>
      assertions.map(({ target }) => target.criteria.id)
    );
    expect(wanted.length).toBeGreaterThan(5);
    expect(
      wanted.filter(
        (name) => !page.querySelector(`[data-ui-bridge-id="${name}"]`)
      )
    ).toEqual([]);
  });

  it("has one main heading, and an alternative or an empty one for every picture", () => {
    expect(page.querySelectorAll("h1")).toHaveLength(1);
    expect(page.querySelectorAll("img:not([alt])")).toHaveLength(0);
  });
});

it("the Impressum and the privacy notice name the company with its postal address", () => {
  for (const text of [
    IMPRESSUM.querySelector("main")?.textContent,
    ANCHORED["/privacy"]?.textContent,
  ]) {
    expect(text).toContain("Qontinui Technologies GmbH");
    expect(text).toContain("Römerstraße 17");
    expect(text).toContain("41462 Neuss");
  }
});

it("the Impressum names who answers for the company and how to reach them", () => {
  const main = IMPRESSUM.querySelector("main");
  for (const fact of [
    "Joshua Spinak",
    "+49 1515 7296980",
    "info@qontinui.com",
    "Amtsgericht Neuss",
    "HRB 25783",
  ]) {
    expect(main?.textContent).toContain(fact);
  }
  expect(main?.querySelector('a[href="tel:+4915157296980"]')).not.toBeNull();
});

it("the terms are the company's own: German law, no placeholder, and what the film promises", () => {
  const terms = html(<TermsPage />);
  const text = terms.textContent ?? "";
  for (const fact of [
    COMPANY.name,
    "German law applies",
    "Neuss",
    CONTACT_EMAIL,
    "add a credit card",
    "new cost estimate",
  ]) {
    expect(text).toContain(fact);
  }
  expect(text).not.toMatch(/\[|State of|Arbitration|\bgames?\b/i);
  const hrefs = [...terms.querySelectorAll("a[href]")].map(
    (a) => a.getAttribute("href") ?? ""
  );
  expect(
    hrefs.map((href) => whyBroken(href, "/terms")).filter(Boolean)
  ).toEqual([]);
});

it("no page or menu in the application leads to the removed documentation", () => {
  const dir = path.join(SRC, "app", "(marketing)", "docs");
  expect(fs.existsSync(dir)).toBe(false);
  expect(
    [...ROUTES].filter((route) => String(route).startsWith("/docs"))
  ).toEqual([]);
  const frame = html(<MarketingLayout>{null}</MarketingLayout>);
  expect(frame.textContent).toContain("Impressum");
  expect(frame.textContent).not.toMatch(
    /\bDocs\b|Documentation|Download Runner/
  );
  const walk = (at: string): string[] =>
    fs.readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(at, entry.name);
      if (entry.isDirectory()) return walk(file);
      return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)
        ? [file]
        : [];
    });
  const LEADS = /(href=\{?|push\(|replace\(|(?:href|route):\s*)["'`]\/docs\b/;
  expect(
    ['href="/docs"', 'route: "/docs/web"', 'push("/docs")'].every((text) =>
      LEADS.test(text)
    )
  ).toBe(true);
  const leading = walk(SRC).filter((file) =>
    LEADS.test(fs.readFileSync(file, "utf8"))
  );
  expect(leading.map((file) => path.relative(SRC, file))).toEqual([]);
});

it("the link check itself can fail", () => {
  expect(whyBroken("/how-it-works", "/")).toBeNull();
  expect(whyBroken("/no-such-page-here", "/")).toBe("no such page");
  expect(whyBroken("/work#nowhere", "/")).toBe("no such place on that page");
  expect(whyBroken("#film", "/work")).toBe("no such place on that page");
  expect(whyBroken("mailto:someone@else.example", "/")).toBe("not our address");
});

/** Every module of these pages, tests left out, relative to `src/`. */
function sources(dir = __dirname): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.(tsx?|css)$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [file]
      : [];
  });
}
const ROUTE_FILES = [
  "page.tsx",
  "work/page.tsx",
  "play/page.tsx",
  "signup/page.tsx",
  "impressum/page.tsx",
].map((file) => path.join(SRC, "app", file));
const isClient = (source: string) =>
  source.trimStart().startsWith('"use client"');

describe("the source of these pages", () => {
  const files = [...sources(), ...ROUTE_FILES];
  const code = files.filter((file) => !file.endsWith(".css"));

  it("is found, subfolders included", () => {
    expect(
      files.some((file) =>
        file.endsWith(path.join("film", "scenes", "plan.tsx"))
      )
    ).toBe(true);
    expect(files.length).toBeGreaterThan(40);
  });

  it("imports only components from client modules into server ones", () => {
    // A Server Component that imports a plain value from a "use client" module receives a client
    // reference, not the value: a mailto href once rendered as `mailto:function() { throw ... }`.
    const offenders: string[] = [];
    for (const file of code) {
      const source = fs.readFileSync(file, "utf8");
      if (isClient(source)) continue;
      for (const [, names = "", from = ""] of source.matchAll(
        /import\s+\{([^}]+)\}\s+from\s+"(\.[^"]+)"/g
      )) {
        const target = path.resolve(path.dirname(file), from);
        const imported = [`${target}.tsx`, `${target}.ts`].find((candidate) =>
          fs.existsSync(candidate)
        );
        if (!imported || !isClient(fs.readFileSync(imported, "utf8"))) continue;
        for (const name of names.split(",").map((s) => s.trim())) {
          if (name && !name.startsWith("type ") && !/^[A-Z][a-z]/.test(name)) {
            offenders.push(`${path.relative(SRC, file)}: ${name} from ${from}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("goes to the sign-up page only by a new document, which leaves the analytics tags behind", () => {
    // `/signup` is off the analytics allowlist: a visitor writes their own words there. A `next/link`
    // or a router push would keep the tags of `/` loaded; see `SignupLink` in `chrome.tsx`.
    const soft = code.filter((file) =>
      /<Link\b[^>]*href=[{"'`]*\/signup|\.(push|replace)\(\s*["'`]\/signup/s.test(
        fs.readFileSync(file, "utf8")
      )
    );
    expect(soft.map((file) => path.relative(SRC, file))).toEqual([]);
    const links = Object.values(PAGES).flatMap((page) => [
      ...page.querySelectorAll('a[href="/signup"]'),
    ]);
    expect(links.length).toBeGreaterThanOrEqual(3);
  });

  it("styles nothing inside an element it found with :has()", () => {
    // `li:has([aria-current]) span` made the browser look at every span of the page again each time an
    // element came or went. The film does that on every frame, and on a phone it cost most of the time.
    const offenders = files
      .filter((file) => file.endsWith(".css"))
      .flatMap((file) => {
        const css = fs
          .readFileSync(file, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "");
        return (
          [...css.matchAll(/([^{}]+)\{/g)]
            .flatMap(([, selectors = ""]) => selectors.split(/,(?![^(]*\))/))
            .map((selector) => selector.trim())
            // There is one `body`, so finding it costs nothing.
            .filter((selector) =>
              /:has\(.*\)[\s>+~]+(?!body$)[^\s>+~]/.test(selector)
            )
            .map((selector) => `${path.relative(SRC, file)}: ${selector}`)
        );
      });
    expect(offenders).toEqual([]);
  });

  it("names no colour outside the design tokens: no hex or rgb() literal", () => {
    const offenders = files.flatMap((file) =>
      [
        ...fs
          .readFileSync(file, "utf8")
          .matchAll(/(?<![&\w])#[0-9a-fA-F]{3,8}\b|\brgba?\(/g),
      ]
        .map(([hit]) => hit)
        // `#b2b` is a place on the work page, not a colour.
        .filter((hit) => hit !== "#b2b")
        .map((hit) => `${path.relative(SRC, file)}: ${hit}`)
    );
    expect(offenders).toEqual([]);
  });
});
