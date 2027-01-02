/**
 * The left menu beside a page with text that is not saved. The menu leaves by
 * script, which no link and no browser prompt sees, so it asks by itself.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLeaveGuard } from "@/components/overview/editing/leave-guard";

const fx = vi.hoisted(() => ({
  push: vi.fn(),
  logout: vi.fn(),
  setActiveTenantId: vi.fn(),
  collapsed: false,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: fx.push }),
  usePathname: () => "/admin/coord/overlord/rules",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({
    user: { id: "u1", email: "you@example.test", is_superuser: true },
    loading: false,
    logout: fx.logout,
  }),
}));
vi.mock("@/contexts/sidebar-context", () => ({
  useSidebar: () => ({
    preferredCollapsed: fx.collapsed,
    isCollapsed: fx.collapsed,
    setIsCollapsed: vi.fn(),
    layout: "desktop",
    drawerOpen: false,
    setDrawerOpen: vi.fn(),
    menuButtonRef: { current: null },
  }),
}));
vi.mock("@/contexts/product-mode-context", () => ({
  useProductMode: () => ({ mode: "ai", setMode: vi.fn() }),
}));
vi.mock("@/contexts/advanced-automation-context", () => ({
  useAdvancedAutomation: () => ({ showAdvancedAutomation: false }),
}));
vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({
    tenants: [
      { id: "t-here", name: "Here", slug: "here" },
      { id: "t-there", name: "There", slug: "there" },
    ],
    activeTenantId: "t-here",
    setActiveTenantId: fx.setActiveTenantId,
  }),
}));
vi.mock("@/contexts/active-runner-context", () => ({
  useActiveRunner: () => ({
    activeRunner: null,
    runners: [],
    pin: null,
    listState: "loaded",
    localityById: new Map(),
    resolution: { status: "unavailable" },
  }),
}));
vi.mock("@/lib/api/operations/tenants", () => ({
  TenantCreateError: class extends Error {},
  createTenant: async () => ({
    tenant_id: "t-new",
    slug: "new",
    display_name: "New",
  }),
  fetchPolicySource: async () => ({ eligible: false }),
}));
vi.mock("@/lib/api/newProjectPoliciesPreference", () => ({
  readNewProjectPolicies: async () => null,
}));
vi.mock("./_hooks/use-sidebar-projects", () => ({
  useSidebarProjects: () => ({ projectId: null, projects: [] }),
}));
vi.mock("./_hooks/use-sidebar-organizations", () => ({
  useSidebarOrganizations: () => ({ switcherOrganizations: [] }),
}));

import { UnifiedSidebar } from "./UnifiedSidebar";

const QUESTION = "What you wrote is not saved yet. Leave the page and lose it?";

function Page({ written }: { written: boolean }) {
  useLeaveGuard(written, QUESTION);
  return <UnifiedSidebar />;
}

type User = ReturnType<typeof userEvent.setup>;
const press = (user: User, name: string) =>
  user.click(screen.getByRole("button", { name }));

/** Each way the menu leaves the page, and how to see that it did. */
const WAYS = [
  {
    way: "an entry",
    leave: (user: User) => press(user, "Notifications"),
    left: fx.push,
  },
  {
    way: "an entry of a group",
    leave: async (user: User) => {
      await press(user, "Work");
      await press(user, "Plans");
    },
    left: fx.push,
  },
  {
    way: "an entry of a group while the menu is narrow",
    narrow: true,
    leave: async (user: User) => {
      await user.click(
        document.querySelector('[data-nav-id="coord-group-work"]')!
      );
      await user.click(await screen.findByRole("menuitem", { name: "Plans" }));
    },
    left: fx.push,
  },
  {
    way: "another project",
    leave: async (user: User) => {
      await user.click(
        screen.getByRole("combobox", { name: "Active project" })
      );
      await user.click(await screen.findByRole("option", { name: "There" }));
    },
    left: fx.setActiveTenantId,
  },
  {
    way: "a project just created",
    leave: async (user: User) => {
      await press(user, "New project");
      await user.type(screen.getByLabelText("Project name"), "New");
      await press(user, "Create project");
      await user.click(
        await screen.findByRole("button", { name: "Open project" })
      );
    },
    left: fx.setActiveTenantId,
  },
  {
    way: "logging out",
    leave: async (user: User) => {
      await user.click(
        document.querySelector('[data-tutorial-id="sidebar-user-menu"]')!
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "Log out" })
      );
    },
    left: fx.logout,
  },
];

const location = window.location;
let confirm: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  confirm = vi.spyOn(window, "confirm");
  // jsdom cannot load a page again.
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...location, href: location.href, reload: vi.fn() },
  });
});

afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: location,
  });
  vi.restoreAllMocks();
});

describe.each(WAYS)("$way", ({ leave, left, narrow = false }) => {
  it.each([
    ["stays when you say no", false],
    ["goes when you say yes", true],
  ])("asks once, and %s", async (_what, answer) => {
    fx.collapsed = narrow;
    confirm.mockReturnValue(answer);
    render(<Page written />);
    await leave(userEvent.setup());
    expect(confirm.mock.calls).toEqual([[QUESTION]]);
    expect(left).toHaveBeenCalledTimes(answer ? 1 : 0);
  });
});

it("asks nothing when all is saved", async () => {
  fx.collapsed = false;
  render(<Page written={false} />);
  await press(userEvent.setup(), "Notifications");
  expect(confirm).not.toHaveBeenCalled();
  expect(fx.push).toHaveBeenCalledWith("/admin/coord/notifications");
});
