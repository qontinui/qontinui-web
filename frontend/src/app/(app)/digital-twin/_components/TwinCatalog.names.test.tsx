/**
 * What the query catalogue calls its rows (plan
 * `2026-12-24-digital-twin-presented-wording-and-catalogue-names` D5): by the
 * name of the part each one answers for, the same name the other lists use,
 * with coord's own id beneath it.
 */

import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectPresentationSafe,
  renderInPresentationMode,
} from "@/test/presentation";
import type { TwinCatalogEntry } from "../_lib/types";

const state = vi.hoisted(() => ({ entries: [] as unknown[] }));

vi.mock("../_hooks/useTwinCatalog", () => ({
  useTwinCatalog: () => ({
    data: { total: state.entries.length, entries: state.entries },
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

import { manifest } from "../_lib/resolve";
import { TwinCatalog } from "./TwinCatalog";

const entry = (id: string, subspace: string): TwinCatalogEntry => ({
  id,
  subspace,
  symbol: `Ξ_${id}`,
  twin: "environment",
  stages: [],
  description: `What ${id} answers.`,
  query_tool: `coord_query_${id}`,
  params: [],
  kind: "snapshot",
  declared_status: "live",
  snapshot: true,
  access: null,
  door: null,
  door_shape: null,
  observed: true,
});

beforeEach(() => {
  state.entries = [
    entry("migration", "schema"),
    entry("schema_object", "schema"),
    entry("dependency", "deps"),
    entry("queue_entry", "queue_before_merge"),
  ];
});

/** The first cell's name and the id beneath it. */
function nameCell(id: string) {
  const [cell] = within(screen.getByTestId(`catalog-row-${id}`)).getAllByRole(
    "cell"
  );
  const [name, code] = [...cell!.children] as HTMLElement[];
  expect(cell!.children).toHaveLength(2);
  return { name: name!, code: code! };
}

describe("the catalogue's Part column", () => {
  it("heads the first column", () => {
    render(<TwinCatalog />);
    expect(screen.getAllByRole("columnheader")[0]).toHaveTextContent(/^Part$/);
  });

  for (const [id, part] of [
    ["migration", "schema"],
    ["dependency", "deps"],
    // Two rows of one part share its name; the id tells them apart.
    ["schema_object", "schema"],
  ] as const) {
    it(`names ${id} by its part, with the id beneath`, () => {
      render(<TwinCatalog />);
      const { name, code } = nameCell(id);
      expect(name.textContent).toBe(part);
      expect(name).toHaveClass("capitalize");
      expect(code.textContent).toBe(id);
      expect(code).toHaveClass("font-mono");
      expect(code).not.toHaveClass("capitalize");
    });
  }

  it("still names a row whose part this page does not list", () => {
    expect(manifest.subspaces.map((s) => s.id)).not.toContain(
      "queue_before_merge"
    );
    render(<TwinCatalog />);
    const { name, code } = nameCell("queue_entry");
    expect(name.textContent).toBe("queue before merge");
    expect(name).toHaveClass("capitalize");
    expect(code.textContent).toBe("queue_entry");
  });
});

describe("the catalogue while presenting", () => {
  it("counts this page's parts that answer, not its rows, and shows no table", () => {
    // Neither a part the page does not list nor a tool nobody serves counts.
    state.entries.push({ ...entry("ci", "ci_overview"), kind: null });
    expect(manifest.subspaces.map((s) => s.id)).toContain("ci_overview");
    const view = renderInPresentationMode(<TwinCatalog />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(document.body).toHaveTextContent(
      "An agent can ask 2 of these parts for a reading itself. Operators see the list of tools here."
    );
    expectPresentationSafe(view);
  });
});
