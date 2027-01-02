/**
 * Which project an overview page's requests go to, read off the requests
 * themselves (plan `2026-12-09-business-customers-web-views` Phase C10).
 *
 * A customer's view names its project on EVERY request. The browser's stored
 * selection is project A throughout, so a request made without the pin carries
 * A and fails the case that makes it: no request function is mocked, only
 * `window.fetch` below them all. That covers the requests these cases make and
 * no others, so a new read needs its route in a page's `asks`, and a new write
 * a case of its own.
 */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Suspense, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientViewFixture,
  clientBasePath,
} from "@/components/overview/__fixtures__/ClientViewFixture";
import {
  DOCUMENT_ID,
  SECOND_DOCUMENT_ID,
  WIKI_SLUG,
  serveOverview,
} from "@/components/overview/__fixtures__/overviewServer";
import {
  REPORT_ID,
  SLUG as REPORT_SLUG,
} from "@/components/overview/blocks/__fixtures__/reportView";
import type { OverviewView } from "@/components/overview/view-context";
import {
  REFUTATION_FINDING,
  populated,
} from "@/components/admin/coord/verificationMetrics.fixture";

const route = vi.hoisted(() => ({
  pathname: "/",
  params: {} as Record<string, string>,
  search: new URLSearchParams(),
  push: vi.fn(),
}));
vi.mock("next/navigation", () => {
  const router = { push: route.push, replace: vi.fn(), refresh: vi.fn() };
  return {
    usePathname: () => route.pathname,
    useParams: () => route.params,
    useRouter: () => router,
    useSearchParams: () => route.search,
  };
});
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { id: "customer-1" } }),
}));

// It refuses a click no person made, and jsdom can't make a trusted one.
vi.mock("@/components/ui/destructive-button", () => ({
  DestructiveButton: ({
    children,
    size: _size,
    ...props
  }: React.ComponentProps<"button"> & { size?: string }) => (
    <button {...props}>{children}</button>
  ),
}));

import { OverviewShell } from "./_components/OverviewShell";
import SummaryPage from "./page";
import ObjectivesPage from "./objectives/page";
import TimelinePage from "./timeline/page";
import CostsPage from "./financials/page";
import TeamPage from "./team/page";
import EstimateEditorPage from "./team/edit/page";
import DocumentsPage from "./documents/page";
import DocumentPage from "./documents/[id]/page";
import ReportsPage from "./reports/page";
import ReportPage from "./reports/[slug]/page";
import WikiIndexPage from "./wiki/page";
import WikiPage from "./wiki/[slug]/page";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

const byId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-ui-bridge-id="${id}"]`);

interface PageCase {
  name: string;
  path: string;
  Page: ComponentType;
  params?: Record<string, string>;
  /** The address's query; the same object on every render, as Next's is. */
  search?: URLSearchParams;
  /** Routes this page must have asked by the time it is settled, so a page
   *  that failed early cannot pass by sending nothing. */
  asks: string[];
}

const PAGES: PageCase[] = [
  {
    name: "Summary",
    path: "",
    Page: SummaryPage,
    asks: [
      "overview/intent-documents",
      "overview/objectives",
      // How far along, finished work, what automation costs, how often it is
      // checked.
      "operations/project-state",
      "operations/plans",
      "operations/domain-cost",
      "operations/coord/verification/metrics",
      "operations/coord/findings",
    ],
  },
  {
    name: "Objectives",
    path: "/objectives",
    Page: ObjectivesPage,
    asks: ["overview/objectives"],
  },
  {
    name: "Timeline",
    path: "/timeline",
    Page: TimelinePage,
    asks: ["overview/schedule"],
  },
  {
    name: "Costs",
    path: "/financials",
    Page: CostsPage,
    asks: [
      "overview/costs/summary",
      "overview/spend/summary",
      "overview/spend/renewals",
      "overview/settings",
      "overview/cost-entries",
      "overview/recurring-costs",
      "overview/cost-categories",
    ],
  },
  {
    name: "Team",
    path: "/team",
    Page: TeamPage,
    asks: [
      "overview/estimates",
      "overview/estimates/e1/rollup",
      `overview/pages/${DOCUMENT_ID}`,
    ],
  },
  {
    name: "the estimate editor",
    path: "/team/edit",
    Page: EstimateEditorPage,
    search: new URLSearchParams({ from_document: SECOND_DOCUMENT_ID }),
    asks: [
      "overview/estimates",
      "overview/estimates/e1",
      `overview/pages/${SECOND_DOCUMENT_ID}`,
    ],
  },
  {
    name: "Documents",
    path: "/documents",
    Page: DocumentsPage,
    asks: ["overview/pages", "overview/files"],
  },
  {
    name: "one document",
    path: `/documents/${DOCUMENT_ID}`,
    Page: DocumentPage,
    params: { id: DOCUMENT_ID },
    asks: [
      `overview/pages/${DOCUMENT_ID}`,
      "overview/files",
      "overview/estimates",
      // The report, measure and schedule blocks in its text.
      "overview/reports",
      "overview/reports/report-platform-review/view",
      "overview/objectives",
      "overview/schedule",
    ],
  },
  {
    name: "Reports",
    path: "/reports",
    Page: ReportsPage,
    asks: ["overview/reports", "overview/report-snapshots"],
  },
  {
    name: "one report",
    path: `/reports/${REPORT_SLUG}`,
    Page: ReportPage,
    params: { slug: REPORT_SLUG },
    asks: [
      "overview/reports",
      `overview/reports/${REPORT_ID}`,
      `overview/reports/${REPORT_ID}/view`,
      "overview/report-snapshots",
    ],
  },
  {
    name: "Wiki",
    path: "/wiki",
    Page: WikiIndexPage,
    asks: ["overview/pages"],
  },
  {
    name: "one wiki page",
    path: `/wiki/${WIKI_SLUG}`,
    Page: WikiPage,
    params: { slug: WIKI_SLUG },
    asks: ["overview/pages", "overview/pages/wiki-1/backlinks"],
  },
];

const NO_SEARCH = new URLSearchParams();

function pageIn(
  tenant: string,
  { path, Page, params = {}, search = NO_SEARCH }: PageCase,
  overrides?: Partial<OverviewView>
) {
  route.pathname = `${clientBasePath(tenant)}${path}`;
  route.params = params;
  route.search = search;
  return (
    <ClientViewFixture tenant={tenant} overrides={overrides}>
      <OverviewShell>
        <Suspense fallback={null}>
          <Page />
        </Suspense>
      </OverviewShell>
    </ClientViewFixture>
  );
}

type Server = ReturnType<typeof serveOverview>;
let server: Server;

/** The routes asked for from request number `since` on, whoever for. */
const asked = (since: number) =>
  server.sent
    .slice(since)
    .map((r) => r.path.replace("/api/v1/", "").replace(/\?.*/, ""));

async function settled({ asks }: PageCase, since = 0) {
  await waitFor(
    () =>
      expect(asked(since)).toEqual(
        expect.arrayContaining(["overview/resources", ...asks])
      ),
    { timeout: 15_000 }
  );
  let count = -1;
  await waitFor(
    () => {
      const before = count;
      count = server.sent.length;
      expect(count).toBe(before);
    },
    { interval: 150, timeout: 10_000 }
  );
  // Still on screen: a page that threw sends nothing more, which is no proof.
  expect(byId("overview.subnav")).not.toBeNull();
}

/** Every request, wherever it goes, that does not name `tenant`. */
const elsewhere = (tenant: string, since = 0) =>
  server.sent.slice(since).filter((r) => r.tenant !== tenant);

const casesNamed = (name: string) => PAGES.find((p) => p.name === name)!;

beforeEach(() => {
  localStorage.clear();
  route.push.mockReset();
  server = serveOverview(A);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a customer's view of project B, in a browser that selected A", () => {
  it.each(PAGES)("$name asks for B, and never for A", async (page) => {
    render(pageIn(B, page));
    await settled(page);
    expect(server.overview().length).toBeGreaterThan(0);
    expect(elsewhere(B)).toEqual([]);
    expect(server.unanswered).toEqual([]);
  });

  it.each(PAGES)(
    "$name, moved on to C, asks nothing more of B",
    async (page) => {
      const { rerender } = render(pageIn(B, page));
      await settled(page);
      const before = server.sent.length;
      rerender(pageIn(C, page));
      await settled(page, before);
      expect(server.sent.length).toBeGreaterThan(before);
      expect(elsewhere(C, before)).toEqual([]);
    }
  );

  it.each(PAGES)(
    "$name, when B can't be loaded, says so and asks for nothing",
    async (page) => {
      render(pageIn(B, page, { hold: true, loadError: "boom" }));
      expect((await screen.findByRole("alert")).textContent).toContain(
        "Couldn’t load this project."
      );
      expect(document.body.textContent).not.toMatch(/list of projects/i);
      expect(server.sent).toEqual([]);
    }
  );

  it("Costs shows B's base currency, not a notice about another tab", async () => {
    const page = casesNamed("Costs");
    render(pageIn(B, page));
    await settled(page);
    await waitFor(() =>
      expect(byId("overview.costs.base-currency.value")?.textContent).toContain(
        "EUR"
      )
    );
    expect(document.body.textContent).not.toContain(
      "Another tab has selected a different project"
    );
  });
});

describe("what a customer's page writes", () => {
  it("saves the base currency in B", async () => {
    const page = casesNamed("Costs");
    render(pageIn(B, page));
    await settled(page);
    fireEvent.click(byId("overview.costs.base-currency.change")!);
    fireEvent.change(byId("overview.costs.base-currency.input")!, {
      target: { value: "GBP" },
    });
    fireEvent.click(byId("overview.costs.base-currency.save")!);
    await waitFor(() =>
      expect(server.sent.filter((r) => r.method === "PUT")).toEqual([
        { method: "PUT", path: "/api/v1/overview/settings", tenant: B },
      ])
    );
    await settled(page);
    expect(elsewhere(B)).toEqual([]);
  });

  it("creates a wiki page in B, and opens it inside the workspace", async () => {
    const page = casesNamed("Wiki");
    render(pageIn(B, page));
    await settled(page);
    fireEvent.click(byId("overview.wiki.new")!);
    fireEvent.change(await screen.findByLabelText(/^Name of the new/), {
      target: { value: "Glossary" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Create/ }));
    await waitFor(() =>
      expect(route.push).toHaveBeenCalledWith(
        `${clientBasePath(B)}/wiki/${WIKI_SLUG}`
      )
    );
    expect(server.sent.filter((r) => r.method === "POST")).toHaveLength(1);
    expect(elsewhere(B)).toEqual([]);
  });

  it("leaves the reader in C when B's page is created after they moved on", async () => {
    const page = casesNamed("Wiki");
    const { rerender } = render(pageIn(B, page));
    await settled(page);
    fireEvent.click(byId("overview.wiki.new")!);
    fireEvent.change(await screen.findByLabelText(/^Name of the new/), {
      target: { value: "Glossary" },
    });
    // Hold the answer until the reader is in C.
    const answered = window.fetch;
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let done = false;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await answered(input, init);
        if (init?.method === "POST") {
          await held;
          done = true;
        }
        return response;
      }
    );
    fireEvent.click(screen.getByRole("button", { name: /^Create/ }));
    await waitFor(() =>
      expect(server.sent.filter((r) => r.method === "POST")).toHaveLength(1)
    );
    const before = server.sent.length;
    rerender(pageIn(C, page));
    await settled(page, before);
    release();
    await waitFor(() => expect(done).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(route.push).not.toHaveBeenCalled();
  });

  it("reads history and restores, uploads, downloads and deletes in B", async () => {
    const page = casesNamed("one document");
    render(pageIn(B, page));
    await settled(page);

    fireEvent.click(byId("overview.document.history-log.toggle")!);
    fireEvent.click(screen.getByRole("button", { name: /^Version history/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Read/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Restore/ }));
    await waitFor(() =>
      expect(server.sent.some((r) => r.path.endsWith("/revert"))).toBe(true)
    );

    fireEvent.change(byId("overview.document.files.input")!, {
      target: {
        files: [new File(["x"], "note.md", { type: "text/markdown" })],
      },
    });
    fireEvent.click(byId("overview.document.files.download-file-1")!);
    fireEvent.click(byId("overview.document.files.delete-file-1")!);
    fireEvent.click(byId("overview.document.files.confirm-delete-file-1")!);
    await waitFor(() => {
      const did = server.sent.map(
        (r) => `${r.method} ${r.path.replace("/api/v1/overview/", "")}`
      );
      expect(did).toEqual(
        expect.arrayContaining([
          "POST files",
          "GET files/file-1/content",
          "DELETE files/file-1",
        ])
      );
      expect(did.some((d) => d.startsWith("GET change-log"))).toBe(true);
    });
    expect(elsewhere(B)).toEqual([]);
  });

  it("reads a report's history and restores a version in B", async () => {
    const page = casesNamed("one report");
    render(pageIn(B, page));
    await settled(page);
    await press("overview.reports.history.toggle");
    await press("overview.reports.history.view-1");
    await press("overview.reports.history.restore");
    await waitFor(() =>
      expect(
        server.sent
          .filter((r) => r.path.includes("/versions"))
          .map((r) => `${r.method} ${r.path.replace(/.*\/versions/, "")}`)
      ).toEqual(expect.arrayContaining(["GET ", "GET /1", "POST /1/revert"]))
    );
    await settled(page);
    expect(elsewhere(B)).toEqual([]);
    expect(server.unanswered).toEqual([]);
  });
});

/** Click a control once it is there and takes clicks. */
async function press(id: string) {
  await waitFor(() => expect(byId(id)).not.toBeNull());
  await waitFor(() => expect(byId(id)).toBeEnabled());
  fireEvent.click(byId(id)!);
}

const type = (id: string, value: string) =>
  fireEvent.change(byId(id)!, { target: { value } });

/** Open a text's editor, change it and save it. */
async function rewrite(id: string) {
  await press(`${id}.edit`);
  type(`${id}.editor.text`, "New text.");
  await press(`${id}.save`);
}

const removeFirst = (table: string) => async () => {
  await press(`${table}.row.0.remove`);
  await press(`${table}.row.0.remove.confirm`);
};

const BILL = "overview.costs.bills.recurring-1:2026-11-01";
const SUMMARY_TEXT = "overview.summary.product-intent-vision.editable";

/** A control for each place that makes a pinned write and is not used in "what a
 *  customer's page writes", and the write it makes. */
const WRITES: {
  does: string;
  page: string;
  act: () => Promise<void>;
  sends: string;
}[] = [
  {
    does: "removes a cost",
    page: "Costs",
    act: removeFirst("overview.costs.entries.table"),
    sends: "DELETE cost-entries/entry-1",
  },
  {
    does: "removes a recurring cost",
    page: "Costs",
    act: removeFirst("overview.costs.recurring.table"),
    sends: "DELETE recurring-costs/recurring-1",
  },
  {
    does: "removes a cost category",
    page: "Costs",
    act: removeFirst("overview.costs.categories.table"),
    sends: "DELETE cost-categories/category-1",
  },
  {
    does: "changes a cost: it has arrived",
    page: "Costs",
    act: () => press("overview.costs.arrive.receive.entry-1"),
    sends: "PATCH cost-entries/entry-1",
  },
  {
    does: "adds a cost: a bill's amount",
    page: "Costs",
    act: async () => {
      type(`${BILL}.amount`, "12.50");
      await press(`${BILL}.save`);
    },
    sends: "POST cost-entries",
  },
  {
    does: "saves a measure's text",
    page: "Objectives",
    act: () => rewrite("overview.objectives.metric.review-scorecard.text"),
    sends: "PATCH intent-documents/success_metric:review-scorecard",
  },
  {
    does: "saves a part of the Summary",
    page: "Summary",
    act: () => rewrite(SUMMARY_TEXT),
    sends: "PATCH intent-documents/product_intent:vision",
  },
  {
    does: "saves a document's text",
    page: "one document",
    act: () => rewrite("overview.document.body"),
    sends: `PATCH pages/${DOCUMENT_ID}`,
  },
  {
    does: "saves a report's text",
    page: "one report",
    act: () => rewrite("overview.reports.narrative.body"),
    sends: `PATCH reports/${REPORT_ID}`,
  },
  {
    does: "withdraws a report's stop",
    page: "one report",
    act: async () => {
      await press("overview.reports.stops.stop-1.withdraw");
      type("overview.reports.stops.stop-1.reason", "Wrong data");
      await press("overview.reports.stops.stop-1.withdraw-confirm");
    },
    sends: "PATCH report-snapshots/stop-1",
  },
  {
    does: "saves the estimate",
    page: "the estimate editor",
    act: () => press("overview.estimate-editor.save"),
    sends: "PATCH estimates/e1",
  },
];

describe("one write on a customer's page", () => {
  it.each(WRITES)("$does in B", async ({ page: name, act, sends }) => {
    const page = casesNamed(name);
    render(pageIn(B, page));
    await settled(page);
    await act();
    const writes = () =>
      server.sent
        .filter((r) => r.method !== "GET")
        .map(({ method, path, tenant }) => ({
          sends: `${method} ${decodeURIComponent(path).replace("/api/v1/overview/", "")}`,
          tenant,
        }));
    await waitFor(() => expect(writes()).not.toEqual([]));
    expect(writes()).toEqual([{ sends, tenant: B }]);
    await settled(page);
    expect(elsewhere(B)).toEqual([]);
    expect(server.unanswered).toEqual([]);
  });
});

/**
 * Console pages a customer's page still links to. Phase C11 removes these
 * links from the customer's view, and this list with them.
 */
const UNTIL_C11 = [
  "/admin/coord/work-units", // ProvenanceLine
  "/admin/coord/verification", // TrustPanel
  "/admin/coord/findings", // TrustPanel, for each refuted unit
  "/admin/coord/prompt-documents", // MetricCard
];

const linksOnPage = () =>
  [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href")!);

/** Links within this app that leave B's workspace. */
const linksOutside = () =>
  linksOnPage()
    .filter((h) => !/^(#|\/\/|[a-z][a-z+.-]*:)/i.test(h))
    .filter((h) => {
      const path = h.replace(/[?#].*/, "");
      const base = clientBasePath(B);
      return !(
        path === base ||
        path.startsWith(`${base}/`) ||
        UNTIL_C11.includes(path)
      );
    });

describe("the links on a customer's page", () => {
  it.each(PAGES)("$name keeps them inside the workspace", async (page) => {
    render(pageIn(B, page));
    await settled(page);
    expect(linksOnPage()).toContain(`${clientBasePath(B)}/wiki`);
    expect(linksOutside()).toEqual([]);
  });

  it("Summary keeps them inside when a finished unit was refuted, too", async () => {
    // The server above answers no Operations read, so the list is never drawn.
    const answered = window.fetch;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const response = await answered(input, init);
        const url = String(input);
        if (url.includes("/verification/metrics"))
          return new Response(JSON.stringify(populated()));
        if (url.includes("/operations/coord/findings"))
          return new Response(
            JSON.stringify({ available: true, findings: [REFUTATION_FINDING] })
          );
        return response;
      }
    );
    const page = casesNamed("Summary");
    render(pageIn(B, page));
    await settled(page);
    await waitFor(() =>
      expect(linksOnPage()).toContain(
        `/admin/coord/findings?id=${REFUTATION_FINDING.finding_id}`
      )
    );
    expect(linksOutside()).toEqual([]);
  });
});
