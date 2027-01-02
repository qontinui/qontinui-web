/**
 * The Installed tab can remove a package from the project it lists, only
 * after a confirmation, and keeps a refusal on screen.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import MarketplacePage from "./page";

const uninstall = vi.fn();
let uninstallError: Error | null = null;
let uninstallPending = false;
let installedFailed = false;

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: "p-2" }),
}));
vi.mock("@/components/require-project", () => ({
  RequireProject: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    data: [
      { id: "p-1", name: "Payroll" },
      { id: "p-2", name: "Invoices" },
    ],
  }),
}));
vi.mock("@/hooks/useCodePackages", () => ({
  usePackageCategories: () => ({ data: [] }),
  usePackages: () => ({ data: undefined, isLoading: false }),
  usePopularPackages: () => ({ data: [], isLoading: false }),
  useInstalledPackages: () => ({
    isError: installedFailed,
    data: installedFailed
      ? undefined
      : [
          {
            package_id: "7",
            package: {
              id: "7",
              slug: "data-extractor",
              name: "Data Extractor",
              description: "Extracts data",
              tags: [],
            },
          },
        ],
    isLoading: false,
  }),
  useInstallPackage: () => ({ mutateAsync: vi.fn(), error: null }),
  useUninstallPackage: () => ({
    mutateAsync: uninstall,
    reset: vi.fn(),
    error: uninstallError,
    isPending: uninstallPending,
  }),
}));

async function openConfirmation() {
  const user = userEvent.setup();
  render(<MarketplacePage />);
  await user.click(screen.getByRole("tab", { name: /installed/i }));
  await user.click(screen.getByRole("button", { name: "Uninstall" }));
  return user;
}

describe("uninstalling from the Installed tab", () => {
  beforeEach(() => {
    uninstall.mockReset();
    uninstallError = null;
    uninstallPending = false;
    installedFailed = false;
  });

  it("asks first, then removes the package from the listed project", async () => {
    uninstall.mockResolvedValue(undefined);
    const user = await openConfirmation();

    expect(screen.getByRole("alertdialog")).toHaveTextContent("Invoices");
    expect(uninstall).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Uninstall" }));

    expect(uninstall).toHaveBeenCalledWith({
      packageId: "7",
      projectId: "p-2",
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("stays open and shows why when the server refuses", async () => {
    uninstallError = new Error("Package not installed in this project");
    uninstall.mockRejectedValue(uninstallError);
    const user = await openConfirmation();

    await user.click(screen.getByRole("button", { name: "Uninstall" }));

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Package not installed in this project"
    );
  });

  it("cannot be dismissed while the request is in flight", async () => {
    uninstallPending = true;
    const user = await openConfirmation();

    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await user.keyboard("{Escape}");

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("does not call a list that failed to load empty", async () => {
    installedFailed = true;
    const user = userEvent.setup();
    render(<MarketplacePage />);
    await user.click(screen.getByRole("tab", { name: /installed/i }));

    expect(
      screen.getByText("Couldn't load installed packages")
    ).toBeInTheDocument();
    expect(screen.queryByText("No installed packages")).toBeNull();
  });
});
