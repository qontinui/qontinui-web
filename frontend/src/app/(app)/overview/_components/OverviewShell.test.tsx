import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientViewFixture } from "@/components/overview/__fixtures__/ClientViewFixture";
import { TEAM_VIEW } from "@/components/overview/__fixtures__/renderInTeamView";
import { serveOverview } from "@/components/overview/__fixtures__/overviewServer";
import {
  OverviewViewProvider,
  type OverviewView,
} from "@/components/overview/view-context";
import { useOverviewCatalog } from "@/components/overview/editing/permissions";
import { useResourceList } from "@/components/overview/editing/useResource";
import { ACTIVE_TENANT_STORAGE_KEY } from "@/services/http-client";
import { OverviewShell } from "./OverviewShell";
import { TeamOverviewViewProvider } from "./TeamOverviewViewProvider";

const route = vi.hoisted(() => ({ pathname: "/overview/financials" }));
vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { id: "u1" } }),
}));
/** Only `TeamOverviewViewProvider` asks it: the shell itself must not. */
const tenant = vi.hoisted(() => ({
  tenants: [{ id: "t1", slug: "project-one", name: "Project One" }],
  activeTenantId: "t1" as string | null,
  loading: false,
  error: null as string | null,
}));
const useTenant = vi.hoisted(() => vi.fn(() => ({ ...tenant })));
vi.mock("@/contexts/tenant-context", async (original) => ({
  ...(await original<object>()),
  useTenant,
}));

const byId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-ui-bridge-id="${id}"]`);
const subnavLinks = () =>
  [...byId("overview.subnav")!.querySelectorAll("a")].map((a) =>
    a.getAttribute("href")
  );

function inTeamView(overrides: Partial<OverviewView> = {}) {
  return render(
    <OverviewViewProvider view={{ ...TEAM_VIEW, ...overrides }}>
      <OverviewShell>
        <p>page body</p>
      </OverviewShell>
    </OverviewViewProvider>
  );
}

let server: ReturnType<typeof serveOverview>;
beforeEach(() => {
  route.pathname = "/overview/financials";
  localStorage.clear();
  server = serveOverview("t1");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useTenant.mockClear();
});

describe("OverviewShell", () => {
  it("lists Reports in the sub-navigation, after Objectives", () => {
    inTeamView();
    const nav = screen.getByRole("navigation", { name: "Overview pages" });
    const names = within(nav)
      .getAllByRole("link")
      .map((l) => l.textContent?.replace(/\(not available yet\)/, "").trim());
    expect(names.indexOf("Reports")).toBe(names.indexOf("Objectives") + 1);
    expect(
      within(nav).getByRole("link", { name: "Reports" }).getAttribute("href")
    ).toBe("/overview/reports");
  });

  it("lays a page's body out at the viewport's width", () => {
    // Without this a wide table on any overview page widens the whole body, and
    // at phone width everything past the screen's edge is cut off.
    const { container } = inTeamView();
    expect(screen.getByText("page body")).toBeInTheDocument();
    expect(
      container.querySelector('[data-slot="scroll-area-viewport"]')?.className
    ).toContain("[&>div]:!block");
  });

  it("needs no TenantProvider: its view says everything", () => {
    inTeamView();
    expect(byId("overview.header.project-name")?.textContent).toBe(
      "Project One"
    );
    expect(useTenant).not.toHaveBeenCalled();
  });

  it("keeps the console's links, height and words", () => {
    inTeamView({ projectName: null });
    expect(subnavLinks()).toContain("/overview");
    expect(subnavLinks()).toHaveLength(11);
    for (const href of subnavLinks())
      expect(href).toMatch(/^\/overview(\/[a-z]+)?$/);
    expect(
      byId("overview.subnav.overview-costs")?.getAttribute("aria-current")
    ).toBe("page");
    expect(byId("overview.page")?.className).toContain("h-[calc(100vh-44px)]");
    expect(byId("overview.header.project-name")?.textContent).toBe(
      "Project not selected"
    );
    expect(byId("overview.header.project-hint")?.textContent).toBe(
      "Choose a project in the sidebar to see its overview."
    );
  });

  it("serves a customer's workspace: its links, its height, no selector to point at", () => {
    route.pathname = "/workspace/b/overview/timeline";
    const draw = (overrides: Partial<OverviewView>) =>
      render(
        <ClientViewFixture tenant="b" overrides={overrides}>
          <OverviewShell>
            <p>page body</p>
          </OverviewShell>
        </ClientViewFixture>
      );
    draw({ projectName: null });
    for (const href of subnavLinks())
      expect(href).toMatch(/^\/workspace\/b\/overview(\/[a-z]+)?$/);
    expect(
      byId("overview.subnav.overview-timeline")?.getAttribute("aria-current")
    ).toBe("page");
    expect(byId("overview.page")?.className).toContain("h-full min-h-0");
    expect(byId("overview.page")?.className).not.toContain("100vh");
    expect(document.body.textContent).not.toContain("sidebar");
    cleanup();
    draw({ projectName: null, hold: true, loadError: "boom" });
    expect(byId("overview.header.project-hint")?.textContent).toBe(
      "This project couldn’t be loaded. Try again in a few minutes."
    );
  });
});

describe("the console's own view", () => {
  function Probe() {
    const { list, reload } = useResourceList("pages", {
      hold: false,
      reloadKey: tenant.activeTenantId,
    });
    const catalog = useOverviewCatalog();
    return (
      <>
        <p>
          {list.state} {catalog.state}
        </p>
        <button onClick={reload}>Read again</button>
      </>
    );
  }
  const page = () => (
    <TeamOverviewViewProvider>
      <OverviewShell>
        <Probe />
      </OverviewShell>
    </TeamOverviewViewProvider>
  );

  it("sends the selection as it stands when each request goes out", async () => {
    render(page());
    await screen.findByText("ready ready");
    expect(server.overview()).toHaveLength(2);
    expect(server.to("t1")).toHaveLength(2);

    // Another tab selects t2. This page has not heard, so its view still says
    // t1; but what it asks next goes out as t2. A pinned view would send t1.
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, "t2");
    fireEvent.click(screen.getByText("Read again"));
    await waitFor(() => expect(server.overview()).toHaveLength(3));
    expect(server.to("t2")).toHaveLength(1);
  });

  it("reads again when the console moves to another project", async () => {
    const { rerender } = render(page());
    await screen.findByText("ready ready");
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, "t2");
    tenant.activeTenantId = "t2";
    try {
      rerender(page());
      await waitFor(() => expect(server.to("t2")).toHaveLength(2));
      expect(server.overview()).toHaveLength(4);
    } finally {
      tenant.activeTenantId = "t1";
    }
  });

  it.each([
    { list: "loads", loading: true, error: null },
    { list: "has failed", loading: false, error: "boom" },
  ])("asks nothing while the project list $list", async (state) => {
    tenant.loading = state.loading;
    tenant.error = state.error;
    try {
      render(
        <TeamOverviewViewProvider>
          <OverviewShell>
            <p>page body</p>
          </OverviewShell>
        </TeamOverviewViewProvider>
      );
      await new Promise((r) => setTimeout(r, 50));
      expect(server.sent).toEqual([]);
    } finally {
      tenant.loading = false;
      tenant.error = null;
    }
  });
});
