/** Who may open the Members page: an administrator of the project on screen. */

import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({
  fetch: vi.fn(() => new Promise(() => {})),
  projects: {} as unknown,
}));
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: fx.fetch },
}));
vi.mock("@/contexts/auth-context", () => ({
  // Everybody administers a project of their own.
  useAuth: () => ({
    isCoordAdmin: true,
    user: { coord_is_admin: true },
    loading: false,
  }),
}));
vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => fx.projects,
  useOptionalTenant: () => fx.projects,
}));

import MembersPage from "./page";

const openedIn = (role: string, loading = false) => {
  fx.projects = {
    tenants: loading ? [] : [{ id: "shared", roles: [role] }],
    activeTenantId: "shared",
    loading,
  };
  render(<MembersPage />);
};

beforeEach(() => {
  fx.fetch.mockClear();
});

it("opens for an administrator", () => {
  openedIn("admin");
  expect(screen.queryByTestId("coord-members-access-denied")).toBeNull();
  expect(fx.fetch).toHaveBeenCalled();
});

it("tells a member why not, and sends no request that would be refused", () => {
  openedIn("developer");
  expect(screen.getByTestId("coord-members-access-denied")).toHaveTextContent(
    "Administrator access required"
  );
  expect(fx.fetch).not.toHaveBeenCalled();
});

it("says nothing about access while your projects are read", () => {
  openedIn("developer", true);
  expect(screen.queryByTestId("coord-members-access-denied")).toBeNull();
  expect(fx.fetch).not.toHaveBeenCalled();
});
