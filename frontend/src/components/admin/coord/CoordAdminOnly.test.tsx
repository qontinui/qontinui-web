/**
 * Who sees a control that changes something: the administrators of the project
 * on screen. Everybody administers their own personal project, so "administers
 * any project" would show it to every member.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { useAuth, useOptionalTenant } = vi.hoisted(() => ({
  useAuth: vi.fn(),
  useOptionalTenant: vi.fn(),
}));
vi.mock("@/contexts/auth-context", () => ({ useAuth }));
vi.mock("@/contexts/tenant-context", () => ({ useOptionalTenant }));

import { CoordAdminOnly, ReadOnlyNotice } from "./CoordAdminOnly";

const PROJECTS = [
  { id: "personal", roles: ["admin", "operator"] },
  { id: "shared", roles: ["developer"] },
];

type Shown = "the control" | "the notice" | "nothing";

function shownTo(
  /** Null: still being read. */
  user: { coord_is_admin: boolean; is_superuser: boolean } | null,
  projects: { tenants: typeof PROJECTS; loading?: boolean } | null,
  activeTenantId = "shared"
): Shown {
  useAuth.mockReturnValue({
    user,
    loading: user === null,
    isCoordAdmin: Boolean(user?.coord_is_admin || user?.is_superuser),
  });
  useOptionalTenant.mockReturnValue(
    projects && { loading: false, ...projects, activeTenantId }
  );
  const { unmount } = render(
    <CoordAdminOnly fallback={<ReadOnlyNotice />}>
      <button>Delete</button>
    </CoordAdminOnly>
  );
  const control = screen.queryByRole("button", { name: "Delete" });
  const notice = screen.queryByTestId("coord-admin-only-notice");
  expect(control && notice).toBeNull();
  const shown = control ? "the control" : notice ? "the notice" : "nothing";
  unmount();
  return shown;
}

describe("CoordAdminOnly", () => {
  beforeEach(() => vi.clearAllMocks());

  const MEMBER = { coord_is_admin: true, is_superuser: false };
  const KNOWN = { tenants: PROJECTS };

  it("shows a control to an administrator of the project on screen only", () => {
    expect(shownTo(MEMBER, KNOWN, "personal")).toBe("the control");
    expect(shownTo(MEMBER, KNOWN, "shared")).toBe("the notice");
  });

  it("shows it to staff in every project", () => {
    const staff = { coord_is_admin: false, is_superuser: true };
    expect(shownTo(staff, KNOWN)).toBe("the control");
  });

  it("shows nothing and claims nothing while you or your projects are being read", () => {
    expect(shownTo(null, KNOWN)).toBe("nothing");
    expect(shownTo(null, null)).toBe("nothing");
    expect(shownTo(MEMBER, { tenants: [], loading: true })).toBe("nothing");
  });

  it("keeps a control while projects that are known are read again", () => {
    const again = { ...KNOWN, loading: true };
    expect(shownTo(MEMBER, again, "personal")).toBe("the control");
  });

  it.each([
    ["could not be read", { tenants: [] }],
    ["are not on the page", null],
  ])("asks about any project where yours %s", (_why, projects) => {
    expect(shownTo(MEMBER, projects)).toBe("the control");
    expect(shownTo({ ...MEMBER, coord_is_admin: false }, projects)).toBe(
      "the notice"
    );
  });
});
