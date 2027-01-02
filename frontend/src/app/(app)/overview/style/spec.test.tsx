/**
 * The page specs `specs/pages/overview-style*`, run against the real pages:
 * their stub bodies are the typed fixtures, and each id and sentence they look
 * for is on the page those bodies make. Spec CI does the same in a browser.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  waitFor,
} from "@/components/overview/__fixtures__/renderInTeamView";
import {
  SPEC_PRODUCT,
  SPEC_PRODUCT_ID,
  SPEC_STYLES,
} from "../_lib/style-fixtures";
import { serveStyle, stubOnScreen } from "../_lib/style-server";

vi.mock("next/navigation", () => ({
  useParams: () => ({ app: "spec-ci-product" }),
}));

import StylePage from "./page";
import StyleProductPage from "./[app]/page";

interface Spec {
  metadata: {
    settleUntilPresent: { id: string }[];
    routeStubs: { urlPattern: string; body: unknown }[];
  };
  states: {
    assertions: {
      id: string;
      expected?: string;
      target: { criteria: { id: string; textContains?: string } };
    }[];
  }[];
}

const SPECS = [
  {
    id: "overview-style",
    path: "/style",
    fixture: SPEC_STYLES,
    Page: StylePage,
  },
  {
    id: "overview-style-product",
    path: `/style/${SPEC_PRODUCT_ID}`,
    fixture: SPEC_PRODUCT,
    Page: StyleProductPage,
  },
];

const read = (id: string): Spec =>
  JSON.parse(
    readFileSync(
      join(
        __dirname,
        "../../../../../specs/pages",
        id,
        "state-machine.derived.json"
      ),
      "utf-8"
    )
  ) as Spec;
const byId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-ui-bridge-id="${id}"]`);

beforeEach(stubOnScreen);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each(SPECS)("the page spec $id", ({ id, path, fixture, Page }) => {
  const spec = read(id);

  it("stubs the read with the typed fixture", () => {
    expect(spec.metadata.routeStubs).toHaveLength(1);
    const [stub] = spec.metadata.routeStubs;
    expect(stub?.urlPattern).toBe(`**/api/v1/overview${path}`);
    expect(stub?.body).toEqual(JSON.parse(JSON.stringify(fixture)));
  });

  it("looks only for what the page shows with it", async () => {
    serveStyle({ [path]: fixture });
    render(<Page />);
    for (const { id: settled } of spec.metadata.settleUntilPresent)
      await waitFor(() => expect(byId(settled), settled).not.toBeNull());
    const assertions = spec.states.flatMap((s) => s.assertions);
    expect(assertions.length).toBeGreaterThan(5);
    for (const { id: name, expected, target } of assertions) {
      const element = byId(target.criteria.id);
      expect(element, name).not.toBeNull();
      // Spec CI reads the criteria alone, so the text has to stand there too.
      expect(target.criteria.textContains, name).toBe(expected);
      if (expected) expect(element, name).toHaveTextContent(expected);
    }
  });
});
