import { createHash } from "crypto";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));

import { LandingPage } from "./landing-page";
import record from "./portofino-build-record-v1.json";
import { LEDGER, WorkPage } from "./work-page";
import {
  BUILT,
  TAPE_FIGURES,
  count,
  longDate,
  longMonth,
  tapeFigures,
} from "./tape-stats";

/** qontinui-web's build-record digest: sorted keys, no spaces, UTF-8 (build_records.py, hub canonical.mjs). */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
}

const MON = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const two = (n: number) => String(n).padStart(2, "0");
function landedUtc(iso: string): string {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
}
function duration(secs: number): string {
  return `${Math.floor(secs / 60)}m ${two(secs % 60)}s`.replace(
    /m 0(\d)s$/,
    "m $1s"
  );
}

// Plan 2026-12-08-qontinui-io-landing-page-shows-the-factorys-built-products, D4: every number on the
// page has a source, and the page cannot drift from it.
describe("where the work page's numbers come from", () => {
  it("the fixture is Portofino's published build record v1, byte for byte in content", () => {
    expect(record.public_slug).toBe("portofino");
    expect(record.version).toBe(1);
    const digest = createHash("sha256")
      .update(canonical(record.document), "utf8")
      .digest("hex");
    expect(digest).toBe(record.content_sha256);
    expect(digest.startsWith("8b0ed000")).toBe(true);
  });

  it("every change-table row is a landed pull request in that record, with its own times and attempts", () => {
    expect(LEDGER.length).toBeGreaterThanOrEqual(4);
    for (const row of LEDGER) {
      const [repo, num] = row.where.split(" #");
      const pr = record.document.prs.find(
        (p) =>
          p.repo === `portofino-pizzeria/${repo}` && p.number === Number(num)
      );
      expect(pr, row.where).toBeDefined();
      expect(pr?.landed_at, row.where).toBeTruthy();
      expect(row.change).toBe(pr?.title);
      expect(row.landed).toBe(landedUtc(pr?.landed_at as string));
      expect(row.ci).toBe(duration(pr?.ci_duration_secs as number));
      expect(row.runs).toBe(pr?.attempts);
    }
  });

  it("the days of both products are the same on every page that names them", () => {
    const { first, main } = BUILT.portofino;
    expect(main.weeks * 7).toBe(
      (Date.parse(main.to) - Date.parse(main.from)) / 86_400_000 + 1
    );
    expect([longMonth(first.from), longMonth(first.to, false)]).toEqual([
      "June 2026",
      "August",
    ]);
    const pageOf = (page: ReactElement) =>
      renderToStaticMarkup(page)
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ");
    const work = pageOf(<WorkPage />);
    for (const shown of [
      "3 weeks of main development, September 2026",
      "Planning started on 16 October 2026; the code was written from 7 November to 6 December 2026.",
      "started with the first commit of its private planning repository on 16 October 2026.",
      "merged in the three weeks from 10 to 30 September 2026; a first version came before, from June to August, and three smaller",
    ]) {
      expect(work).toContain(shown);
    }
    const home = pageOf(<LandingPage />);
    for (const shown of [
      "The main development took three weeks, in September 2026.",
      "Planning began in October 2026, and the code took 30 days.",
    ]) {
      expect(home).toContain(shown);
    }
  });

  it("the tape's printed figures are computed from its data", () => {
    const f = tapeFigures();
    expect(f).toEqual(TAPE_FIGURES);
    expect([
      f.commits,
      f.nightPercent,
      f.activeDays,
      f.days,
      f.maxPerHour,
      f.codeDays,
    ]).toEqual([1434, 34, 30, 30, 28, 30]);
    render(<WorkPage />);
    const text = document.body.textContent ?? "";
    for (const shown of [
      `${count(f.commits)} commits`,
      `${f.nightPercent}% of them`,
      `${f.activeDays} of ${f.days}`,
      `${count(f.mergedPullRequests)} merged pull requests`,
      `${count(f.acceptanceSpecs)} acceptance checks`,
      `${count(f.testFiles)} test files`,
      `${f.codeDays} days of code`,
      `${longDate(f.firstCommit, false)} to ${longDate(f.lastCommit)}`,
    ]) {
      expect(text, shown).toContain(shown);
    }
    // The chart's resting accessible value states the same figures, computed rather than typed.
    const value =
      document
        .querySelector('[data-ui-bridge-id="landing-production-tape"]')
        ?.getAttribute("aria-valuetext") ?? "";
    for (const stated of [
      `${count(f.commits)} commits`,
      `${f.activeDays} of ${f.days} days`,
      `${f.nightPercent}%`,
      `up to ${f.maxPerHour}`,
    ]) {
      expect(value, stated).toContain(stated);
    }
  });
});
