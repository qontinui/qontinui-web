/**
 * The details form picks a category by its served id and ties each error to
 * its field (plan
 * `2026-11-07-the-marketplace-install-and-publish-requests-match-the-api-contract`).
 *
 * Mutations: emitting the option's string value, or `NaN` for "No category",
 * reds a category case; dropping the error attributes reds the marked field.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";

vi.mock("@/hooks/useCodePackages", () => ({
  usePackageCategories: () => ({
    data: [
      { id: 41, name: "Image Processing" },
      { id: 42, name: "Data Extraction" },
    ],
    isError: false,
  }),
}));

import { DetailsTab } from "./DetailsTab";

function renderTab(props: Partial<ComponentProps<typeof DetailsTab>> = {}) {
  const onCategoryChange = vi.fn();
  render(
    <DetailsTab
      name="my-package"
      nameLocked={false}
      description="Does one thing well"
      functionName="run"
      categoryId={null}
      tags={[]}
      tagInput=""
      license="MIT"
      fieldErrors={{}}
      onNameChange={vi.fn()}
      onDescriptionChange={vi.fn()}
      onFunctionNameChange={vi.fn()}
      onCategoryChange={onCategoryChange}
      onTagInputChange={vi.fn()}
      onAddTag={vi.fn()}
      onRemoveTag={vi.fn()}
      onLicenseChange={vi.fn()}
      {...props}
    />
  );
  return onCategoryChange;
}

async function pickCategory(name: string) {
  screen.getByLabelText("Category").focus();
  await userEvent.keyboard("{Enter}");
  (await screen.findByRole("option", { name })).focus();
  await userEvent.keyboard("{Enter}");
}

describe("DetailsTab", () => {
  it("picks a served category by its id", async () => {
    const picked = renderTab();
    await pickCategory("Data Extraction");
    expect(picked).toHaveBeenLastCalledWith(42);
  });

  it("clears a picked category", async () => {
    const picked = renderTab({ categoryId: 42 });
    await pickCategory("No category");
    expect(picked).toHaveBeenLastCalledWith(null);
  });

  it("marks a field that breaks its rule, and says which rule", () => {
    renderTab({
      name: "My Package",
      functionName: "",
      fieldErrors: { name: "Lowercase only", functionName: "Required" },
    });

    const name = screen.getByLabelText("Package Name *");
    expect(name).toBeInvalid();
    expect(name).toHaveAccessibleDescription("Lowercase only");
    // An empty field is not nagged at, and a valid one is not marked.
    expect(screen.getByLabelText("Function Name *")).toBeValid();
    expect(screen.queryByText("Required")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Description *")).toBeValid();
  });

  it("fixes the name of a package that already exists", () => {
    renderTab({ nameLocked: true });

    expect(screen.getByLabelText("Package Name *")).toBeDisabled();
    expect(screen.getByText(/its name is fixed/)).toBeInTheDocument();
  });
});
