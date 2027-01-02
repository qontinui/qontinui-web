import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useRequiredPageWriteGuard } from "../../../prompt-documents/_hooks/usePageWriteGuardContext";
import { OverlordPage } from "./OverlordPage";

const { useAuth, useOptionalTenant } = vi.hoisted(() => ({
  useAuth: vi.fn(),
  useOptionalTenant: vi.fn(),
}));
vi.mock("@/contexts/auth-context", () => ({ useAuth }));
vi.mock("@/contexts/tenant-context", () => ({ useOptionalTenant }));

const PROJECT = "qontinui.active_tenant_id";

function Pinned() {
  return <button>{useRequiredPageWriteGuard().pin?.tenant ?? "none"}</button>;
}

beforeEach(() => {
  localStorage.clear();
  useAuth.mockReturnValue({ user: { id: "one" }, isCoordAdmin: true });
  useOptionalTenant.mockReturnValue(null);
});

describe("the note for a member", () => {
  const PROJECTS = [
    { id: "their-own", roles: ["admin"] },
    { id: "shared", roles: ["developer"] },
  ];
  /** Everybody administers a project of their own. */
  const user = { id: "one", coord_is_admin: true };
  const noteIn = (activeTenantId: string, over: object = {}) => {
    useAuth.mockReturnValue({ user, isCoordAdmin: true });
    useOptionalTenant.mockReturnValue({
      tenants: PROJECTS,
      activeTenantId,
      loading: false,
      error: null,
      ...over,
    });
    const { unmount } = render(<OverlordPage>The page</OverlordPage>);
    const note = screen.queryByTestId("overlord-member-note")?.textContent;
    unmount();
    return note ?? null;
  };

  it("says why nothing can be changed, and who “you” is", () => {
    expect(noteIn("shared")).toBe(
      "You read this page as a member of the project. “You” on it means its administrators: only they can change something here."
    );
    expect(noteIn("their-own")).toBeNull();
  });

  it("does not flash while it is not known who reads", () => {
    expect(noteIn("shared", { tenants: [], loading: true })).toBeNull();
    useAuth.mockReturnValue({ user: null, isCoordAdmin: false, loading: true });
    render(<OverlordPage>The page</OverlordPage>);
    expect(screen.queryByTestId("overlord-member-note")).toBeNull();
  });
});

describe("OverlordPage", () => {
  it("holds the page to the project it was opened in, and locks it when another tab switches", () => {
    localStorage.setItem(PROJECT, "t-page");
    render(
      <OverlordPage>
        <Pinned />
      </OverlordPage>
    );
    expect(
      screen.getByRole("group", { name: "The overlord" })
    ).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "t-page" });
    expect(button).toBeEnabled();

    act(() => {
      localStorage.setItem(PROJECT, "t-other");
      window.dispatchEvent(
        new StorageEvent("storage", { key: PROJECT, newValue: "t-other" })
      );
    });
    expect(button).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The active project was changed in another tab"
    );
  });
});

describe("the line above each of the three pages", () => {
  /** As after a choice in the selector of this tab. */
  const inProject = (activeTenantId: string) => {
    localStorage.setItem(PROJECT, activeTenantId);
    useOptionalTenant.mockReturnValue({
      tenants: [
        { id: "t-one", name: "The first project", roles: ["admin"] },
        { id: "t-two", name: "The second project", roles: ["admin"] },
      ],
      activeTenantId,
      loading: false,
      error: null,
    });
  };

  it("leads to the other two, and names the project", () => {
    inProject("t-two");
    render(<OverlordPage page="rules">The page</OverlordPage>);
    const nav = screen.getByRole("navigation", {
      name: "The overlord's pages",
    });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")])
    ).toEqual([
      ["Activity", "/admin/coord/overlord"],
      ["Training", "/admin/coord/overlord/training"],
    ]);
    expect(within(nav).getByText("Rules")).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(screen.getByText("The second project")).toBeInTheDocument();
  });

  it("is left out by a page that is none of them", () => {
    inProject("t-one");
    render(<OverlordPage>The page</OverlordPage>);
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("does not take what you wrote into another project", async () => {
    const page = () => (
      <OverlordPage page="rules">
        <input aria-label="Why" />
      </OverlordPage>
    );
    inProject("t-one");
    const { rerender } = render(page());
    await userEvent.type(screen.getByLabelText("Why"), "only for the first");
    rerender(page());
    expect(screen.getByLabelText("Why")).toHaveValue("only for the first");

    inProject("t-two");
    rerender(page());
    expect(screen.getByText("The second project")).toBeInTheDocument();
    expect(screen.getByLabelText("Why")).toHaveValue("");
  });
});
