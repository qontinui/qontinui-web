/**
 * The "Held here, governed elsewhere" card (`./HeldElsewhereRepos.tsx`): the
 * census read (absent / null is UNKNOWN, never empty), which rows belong to
 * the active tenant, and the card's rendered list and removal read-back.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ACTIVE = "c231d9da-0ca8-4fe4-bd81-0e3d6c20339a";
const PIZZERIA = "7ac125b6-391b-4d64-8493-27305b25c5b9";

const fetchCrossTenantRepos = vi.fn();
const unenrollRepo = vi.fn();

vi.mock("@/lib/api/operations/prMerge", () => ({
  fetchCrossTenantRepos: () => fetchCrossTenantRepos(),
}));
vi.mock("@/lib/api/operations/prMergeOnboarding", async (orig) => ({
  ...(await orig<typeof import("@/lib/api/operations/prMergeOnboarding")>()),
  unenrollRepo: (...a: unknown[]) => unenrollRepo(...a),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { id: "u" } }),
}));
vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({
    tenants: [
      { id: ACTIVE, slug: "qontinui", name: "Qontinui" },
      { id: PIZZERIA, slug: "pizzeria", name: "Pizzeria" },
    ],
    activeTenantId: ACTIVE,
  }),
}));
vi.mock("@/lib/coord-admin", () => ({
  isActiveTenantCoordAdmin: () => true,
}));
let storedTenant: string | null = ACTIVE;
vi.mock("@/services/http-client", async (orig) => ({
  ...(await orig<typeof import("@/services/http-client")>()),
  readActiveTenantId: () => storedTenant,
}));
// The real dialog's confirm is a DestructiveButton that refuses a synthetic
// click; stand it in with one that consents, so the read-back can be driven.
vi.mock("./ConnectedOrgsUnenroll", async (orig) => ({
  ...(await orig<typeof import("./ConnectedOrgsUnenroll")>()),
  StopGoverningDialog: ({
    repo,
    onConfirm,
  }: {
    repo: string;
    onConfirm: (repo: string, reason: string, tenantId: string) => void;
  }) => (
    <button
      data-testid="stub-confirm"
      onClick={() => onConfirm(repo, "cleanup", ACTIVE)}
    >
      confirm
    </button>
  ),
}));

import {
  HeldElsewhereRepos,
  heldElsewhere,
  readCensus,
  stillHolds,
  tenantWords,
  type CrossTenantRepo,
} from "./HeldElsewhereRepos";

function repo(
  name: string,
  owning: string | null,
  rows: Array<[string, string, string]>
): CrossTenantRepo {
  return {
    repo: name,
    owning_tenant: owning,
    governed_by: owning ? "org" : "unbound",
    classification: "cross_tenant",
    enrollments: rows.map(([tenant_id, role, classification]) => ({
      tenant_id,
      role,
      classification,
      created_at: "2026-07-01T00:00:00Z",
    })),
  };
}

const PORTOFINO = repo("portofino-pizzeria/web", PIZZERIA, [
  [ACTIVE, "owner", "foreign_enrollment"],
  [PIZZERIA, "owner", "owner"],
]);

describe("readCensus", () => {
  it("reads a list, and reads absent or null as UNKNOWN, never empty", () => {
    expect(readCensus({ cross_tenant_repos: [] })).toEqual({
      state: "loaded",
      repos: [],
    });
    expect(readCensus({}).state).toBe("unknown");
    expect(readCensus(null).state).toBe("unknown");
    const failed = readCensus({
      cross_tenant_repos: null,
      cross_tenant_repos_error: "pool timed out",
    });
    expect(failed.state).toBe("unknown");
    expect(failed.state === "unknown" && failed.reason).toContain(
      "pool timed out"
    );
  });
});

describe("heldElsewhere", () => {
  it("lists only the active tenant's rows on repos it does not govern", () => {
    const governedHere = repo("qontinui/x", ACTIVE, [
      [ACTIVE, "owner", "owner"],
      [PIZZERIA, "owner", "foreign_enrollment"],
    ]);
    const notMine = repo("other/y", PIZZERIA, [
      [PIZZERIA, "owner", "owner"],
      ["t3", "observer", "observer"],
    ]);
    const unbound = repo("loose/z", null, [[ACTIVE, "owner", "unbound_owner"]]);
    const rows = heldElsewhere(
      [governedHere, notMine, PORTOFINO, unbound],
      ACTIVE
    );
    expect(rows.map((r) => r.repo)).toEqual([
      "loose/z",
      "portofino-pizzeria/web",
    ]);
    expect(rows[1]).toMatchObject({
      owningTenant: PIZZERIA,
      role: "owner",
      classification: "foreign_enrollment",
    });
    expect(heldElsewhere([PORTOFINO], null)).toEqual([]);
  });

  it("names a tenant by its project name, else its id", () => {
    const tenants = [{ id: PIZZERIA, name: "Pizzeria" }];
    expect(tenantWords(PIZZERIA, tenants)).toBe("Pizzeria");
    expect(tenantWords("abc", tenants)).toBe("tenant abc");
    expect(tenantWords(null, tenants)).toBe("no tenant");
  });
});

describe("HeldElsewhereRepos card", () => {
  beforeEach(() => {
    fetchCrossTenantRepos.mockReset();
    unenrollRepo.mockReset();
  });

  it("lists a foreign enrollment of the active tenant with its governing tenant", async () => {
    fetchCrossTenantRepos.mockResolvedValue({
      cross_tenant_repos: [PORTOFINO],
    });
    await act(async () => {
      render(<HeldElsewhereRepos />);
    });
    expect(screen.getByTestId("held-elsewhere-count").textContent).toBe("1");
    expect(
      screen.getByTestId("held-elsewhere-row-portofino-pizzeria/web")
        .textContent
    ).toContain("governed by Pizzeria");
  });

  it("says UNKNOWN, not empty, when the census field is absent", async () => {
    fetchCrossTenantRepos.mockResolvedValue({});
    await act(async () => {
      render(<HeldElsewhereRepos />);
    });
    expect(screen.getByTestId("held-elsewhere-unknown")).toBeTruthy();
    expect(screen.queryByTestId("held-elsewhere-empty")).toBeNull();
  });

  it("collapses a gateway's HTML error page to its status and one line", async () => {
    fetchCrossTenantRepos.mockRejectedValue(
      new Error(
        "GET /api/v1/operations/pr-merge/cross-tenant-repos failed: 504 - " +
          "<!DOCTYPE html><html><head><title>qontinui.io | 504: Gateway time-out</title>" +
          '</head><body><div id="cf-wrapper">' +
          "x".repeat(4000) +
          "</div></body></html>"
      )
    );
    await act(async () => {
      render(<HeldElsewhereRepos />);
    });
    const line = screen.getByTestId("held-elsewhere-unknown").textContent ?? "";
    expect(line).toContain("504");
    expect(line).not.toContain("<");
    expect(line).not.toContain("DOCTYPE");
    expect(line.length).toBeLessThan(400);
  });

  it("says the measured empty set when the census lists nothing of ours", async () => {
    fetchCrossTenantRepos.mockResolvedValue({ cross_tenant_repos: [] });
    await act(async () => {
      render(<HeldElsewhereRepos />);
    });
    expect(screen.getByTestId("held-elsewhere-empty")).toBeTruthy();
  });

  it("opens the consent dialog from the expanded row", async () => {
    fetchCrossTenantRepos.mockResolvedValue({
      cross_tenant_repos: [PORTOFINO],
    });
    await act(async () => {
      render(<HeldElsewhereRepos />);
    });
    fireEvent.click(
      screen
        .getByTestId("held-elsewhere-row-portofino-pizzeria/web")
        .querySelector("button") as HTMLElement
    );
    fireEvent.click(
      screen.getByTestId("held-elsewhere-stop-portofino-pizzeria/web")
    );
    expect(screen.getByTestId("stub-confirm")).toBeTruthy();
    expect(unenrollRepo).not.toHaveBeenCalled();
  });
});

describe("stillHolds", () => {
  it("reads this tenant's own row, whoever governs the repo now", () => {
    expect(stillHolds([PORTOFINO], ACTIVE, "Portofino-Pizzeria/Web")).toBe(
      true
    );
    const movedHere = { ...PORTOFINO, owning_tenant: ACTIVE };
    expect(stillHolds([movedHere], ACTIVE, "portofino-pizzeria/web")).toBe(
      true
    );
    expect(stillHolds([], ACTIVE, "portofino-pizzeria/web")).toBe(false);
    const ownRowGone = repo("portofino-pizzeria/web", PIZZERIA, [
      [PIZZERIA, "owner", "owner"],
      ["t3", "observer", "observer"],
    ]);
    expect(stillHolds([ownRowGone], ACTIVE, "portofino-pizzeria/web")).toBe(
      false
    );
  });
});

describe("HeldElsewhereRepos removal read-back", () => {
  const REPO = "portofino-pizzeria/web";

  beforeEach(() => {
    fetchCrossTenantRepos.mockReset();
    unenrollRepo.mockReset();
    storedTenant = ACTIVE;
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function confirmRemoval() {
    await act(async () => {
      render(<HeldElsewhereRepos />);
    });
    fireEvent.click(
      screen
        .getByTestId(`held-elsewhere-row-${REPO}`)
        .querySelector("button") as HTMLElement
    );
    fireEvent.click(screen.getByTestId(`held-elsewhere-stop-${REPO}`));
    await act(async () => {
      fireEvent.click(screen.getByTestId("stub-confirm"));
    });
  }

  function outcome() {
    return screen
      .getByTestId(`held-elsewhere-outcome-${REPO}`)
      .getAttribute("data-outcome");
  }

  it("reads done only once a re-read no longer lists this tenant's row", async () => {
    unenrollRepo.mockResolvedValue(undefined);
    fetchCrossTenantRepos
      .mockResolvedValueOnce({ cross_tenant_repos: [PORTOFINO] })
      .mockResolvedValueOnce({ cross_tenant_repos: [PORTOFINO] })
      .mockResolvedValue({ cross_tenant_repos: [] });
    await confirmRemoval();
    expect(unenrollRepo).toHaveBeenCalledWith(REPO, "cleanup", ACTIVE);
    expect(outcome()).toBe("reading-back");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(outcome()).toBe("done");
  });

  it("says UNKNOWN when the row is still listed at the cap", async () => {
    unenrollRepo.mockResolvedValue(undefined);
    fetchCrossTenantRepos.mockResolvedValue({
      cross_tenant_repos: [PORTOFINO],
    });
    await confirmRemoval();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40_000);
    });
    expect(outcome()).toBe("unknown");
    expect(
      screen.getByTestId(`held-elsewhere-outcome-${REPO}`).textContent
    ).toContain("still lists");
  });

  it("says UNKNOWN, never done, when the re-reads degrade to {}", async () => {
    unenrollRepo.mockResolvedValue(undefined);
    fetchCrossTenantRepos
      .mockResolvedValueOnce({ cross_tenant_repos: [PORTOFINO] })
      .mockResolvedValue({});
    await confirmRemoval();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40_000);
    });
    expect(outcome()).toBe("unknown");
  });

  it("says UNKNOWN when the browser's project moves during the read-back", async () => {
    unenrollRepo.mockResolvedValue(undefined);
    fetchCrossTenantRepos
      .mockResolvedValueOnce({ cross_tenant_repos: [PORTOFINO] })
      .mockResolvedValue({ cross_tenant_repos: [] });
    await act(async () => {
      render(<HeldElsewhereRepos />);
    });
    fireEvent.click(
      screen
        .getByTestId(`held-elsewhere-row-${REPO}`)
        .querySelector("button") as HTMLElement
    );
    fireEvent.click(screen.getByTestId(`held-elsewhere-stop-${REPO}`));
    storedTenant = PIZZERIA;
    await act(async () => {
      fireEvent.click(screen.getByTestId("stub-confirm"));
    });
    expect(outcome()).toBe("unknown");
    expect(
      screen.getByTestId(`held-elsewhere-outcome-${REPO}`).textContent
    ).toContain("changed during the read-back");
  });

  it("shows a refusal and re-reads once", async () => {
    unenrollRepo.mockRejectedValue(
      new Error(
        `DELETE /api/v1/operations/pr-merge/onboarding/repos/${REPO} failed: 403 - {"error":"strategy_admin_required"}`
      )
    );
    fetchCrossTenantRepos.mockResolvedValue({
      cross_tenant_repos: [PORTOFINO],
    });
    await confirmRemoval();
    expect(outcome()).toBe("refused");
    // The initial read, then the one re-read after the refusal.
    expect(fetchCrossTenantRepos).toHaveBeenCalledTimes(2);
  });
});
