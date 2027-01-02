/**
 * Who reads the page. For tests only:
 *
 *   vi.mock("@/contexts/auth-context", async () => {
 *     const { reader } = await import("../_shared/__fixtures__/reader");
 *     return { useAuth: reader.useAuth };
 *   });
 *   vi.mock("@/contexts/tenant-context", async () => {
 *     const { reader } = await import("../_shared/__fixtures__/reader");
 *     return { useOptionalTenant: reader.useOptionalTenant };
 *   });
 *
 * Everybody administers a project of their own, so "administers any project" is
 * true for a member of this one too.
 */

import type { TenantContextValue } from "@/contexts/tenant-context";

const PROJECT = "qontinui.active_tenant_id";

let projects: TenantContextValue;

const project = (id: string, role: string) => ({
  id,
  slug: id,
  name: `The project ${id}`,
  roles: [role],
});

/**
 * From now on the reader has this role in the project that is stored. While the
 * list of their projects is `loading`, nothing says which.
 */
export function readAs(
  role: "admin" | "developer",
  { loading = false } = {}
): void {
  const here = localStorage.getItem(PROJECT) ?? "here";
  projects = {
    tenants: loading
      ? []
      : [project(here, role), project("their-own", "admin")],
    activeTenantId: here,
    isMultiTenant: true,
    loading,
    error: null,
    setActiveTenantId: () => {},
    refresh: async () => true,
  };
}

const auth = { user: { id: "one", coord_is_admin: true }, isCoordAdmin: true };

export const reader = {
  useAuth: () => auth,
  useOptionalTenant: () => projects,
};
