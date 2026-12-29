// @vitest-environment node
/**
 * Spec CI opens the two run detail pages over the canned answers in their
 * specs (`metadata.routeStubs`). A page reads a run in several requests, and
 * one without a stub goes to the backend, which refuses the sentinel's ids.
 * The page logs that as an error, and one such error fails the gate for every
 * pull request.
 *
 * So the service the pages read through runs here over those answers alone.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { HttpClient } from "@/services/http-client";
import { TestingService, type TestRunDetail } from "@/services/testing-service";

const RUN_ID = "spec-ci-sentinel-run";

/** What each page reads besides the run, its steps and its deficiencies. */
const PANELS: Record<
  string,
  (service: TestingService, run: TestRunDetail) => Promise<unknown>[]
> = {
  "testing-run-detail": (service, run) => [
    service.getStateGraph(run.project_id, run.workflow_id),
  ],
  "qa-dashboard-run-detail": (service, run) => [
    service.getStateGraph(run.project_id, run.workflow_id),
    service.getCoverageTrends(run.project_id),
  ],
};

interface RouteStub {
  urlPattern: string;
  body: { pagination?: { limit: number } };
}

/** As Playwright reads a pattern: `**` is any text, and `?` is only a `?`. */
function fits(urlPattern: string, url: string): boolean {
  const source = urlPattern
    .split("**")
    .map((text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`).test(url);
}

/** Answers from the stubs of a spec, and notes what they do not answer. */
class StubbedApi {
  unanswered: string[] = [];
  /** Per request for a list: the rows asked for, and the answer's own limit. */
  limits: { path: string; asked: string | null; answered: string }[] = [];

  constructor(private readonly stubs: RouteStub[]) {}

  async get(address: string): Promise<unknown> {
    const url = new URL(address, "http://localhost:3001");
    // Of several patterns that fit, Playwright takes the one added last.
    const stub = this.stubs
      .filter(({ urlPattern }) => fits(urlPattern, url.href))
      .at(-1);
    if (!stub) {
      this.unanswered.push(url.pathname);
      throw new Error(`GET ${address} failed: 422 - {}`);
    }
    if (stub.body.pagination) {
      this.limits.push({
        path: url.pathname,
        asked: url.searchParams.get("limit"),
        answered: String(stub.body.pagination.limit),
      });
    }
    return stub.body;
  }
}

describe.each(Object.entries(PANELS))("the stubs of %s", (specId, panels) => {
  async function readPage() {
    const file = join(
      __dirname,
      "../../specs/pages",
      specId,
      "state-machine.derived.json"
    );
    const spec = JSON.parse(readFileSync(file, "utf8")) as {
      metadata: { routeStubs: RouteStub[] };
    };
    const api = new StubbedApi(spec.metadata.routeStubs);
    const service = new TestingService(api as unknown as HttpClient);
    const run = await service.getTestRun(RUN_ID);
    // A read that fails here is one of `unanswered`.
    await Promise.allSettled(panels(service, run));
    return { api, run };
  }

  it("answer every request of the page", async () => {
    const { api } = await readPage();
    expect(api.unanswered).toEqual([]);
  });

  it("answer each list with the page size that was asked for", async () => {
    const { api } = await readPage();
    expect(api.limits.length).toBeGreaterThan(1);
    expect(api.limits.filter((l) => l.asked !== l.answered)).toEqual([]);
  });

  it("give the run its coverage, and counts that fit its lists", async () => {
    const { run } = await readPage();
    expect(run).toMatchObject({
      coverage_percentage: 80,
      states_covered: 8,
      total_states: 10,
    });
    expect(run.transitions).toHaveLength(run.total_transitions);
    expect(run.deficiencies).toHaveLength(run.deficiencies_found);
  });
});
