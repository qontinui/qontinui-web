/**
 * The category filter offers the categories the API serves and filters by id
 * (plan
 * `2026-11-07-the-marketplace-install-and-publish-requests-match-the-api-contract`).
 *
 * Mutation: emitting the category's name (or a slug) instead of its id reds
 * the first case; the search route answers 422 to anything but an integer.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MarketplaceCategory } from "@/types/code-packages";

const state = vi.hoisted(() => ({
  categories: { data: undefined, isError: false } as {
    data: MarketplaceCategory[] | undefined;
    isError: boolean;
  },
}));

vi.mock("@/hooks/useCodePackages", () => ({
  usePackageCategories: () => state.categories,
}));

import { PackageSearchBar } from "./PackageSearchBar";

const SERVED = [
  { id: 41, name: "Image Processing" },
  { id: 42, name: "Data Extraction" },
];

async function openFilters() {
  await userEvent.click(screen.getByRole("button", { name: /filters/i }));
  await screen.findByText("Filter by");
}

beforeEach(() => {
  state.categories = { data: SERVED, isError: false };
});

describe("PackageSearchBar categories", () => {
  it("lists the served categories and filters by the chosen one's id", async () => {
    const onSearch = vi.fn();
    render(<PackageSearchBar onSearch={onSearch} />);
    await openFilters();

    expect(
      screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent)
    ).toEqual([
      "Verified packages only",
      "Image Processing",
      "Data Extraction",
    ]);
    await userEvent.click(
      screen.getByRole("menuitemcheckbox", { name: "Data Extraction" })
    );

    await waitFor(() =>
      expect(onSearch).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: 42 })
      )
    );
    expect(screen.getByText(/Category: Data Extraction/)).toBeInTheDocument();
  });

  it("shows no category section when the API serves none", async () => {
    state.categories = { data: [], isError: false };
    render(<PackageSearchBar onSearch={vi.fn()} />);
    await openFilters();

    expect(screen.queryByText("Category")).not.toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  });

  it("says so when the categories could not be read", async () => {
    state.categories = { data: undefined, isError: true };
    render(<PackageSearchBar onSearch={vi.fn()} />);
    await openFilters();

    expect(
      screen.getByText("Categories could not be loaded")
    ).toBeInTheDocument();
  });
});
