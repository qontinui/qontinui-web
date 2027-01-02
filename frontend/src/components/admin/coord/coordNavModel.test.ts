/**
 * coordNavModel — the Coord Console's page structure.
 *
 * Both renderers read this model (the app sidebar and the console header's
 * crumb), so the structural decisions are pinned here once:
 *  - operator gating: operator-only items (Merge Settings, and every `Dev Ops`
 *    member except `Overview`). The GROUP flag and the ITEM flag are
 *    independent: `Dev Ops` stays member-visible carrying exactly one entry
 *    (resolved Q3 of `2026-08-25-coord-console-intent-and-devops-sections`)
 *  - `Intent` holds the prompt-document cluster and `Merge` no longer does,
 *    while `Gate Clearance` stays in `Merge`, because a gate is merge-chain
 *    machinery (Phase 3 / resolved Q2 of the same plan)
 *  - agent tooling (Agent Commands / Agent Skills) sits in `Work` beside
 *    Agents, never in `Merge` (plan `2026-08-20-fleet-served-agent-skills`)
 *  - no two hrefs prefix one another, which is what lets both renderers
 *    match a page's detail routes by prefix without double-highlighting —
 *    except an `exactMatch` leaf (the overlord's Activity), which matches its
 *    own path only and so cannot claim the pages its href prefixes
 */

import { describe, expect, it } from "vitest";
import {
  DIRECT_TABS,
  GROUPS,
  findActiveLeaf,
  isLeafActive,
  navEntryVisibleTo,
  type NavGroup,
  type NavViewer,
} from "./coordNavModel";
import { isActiveTenantCoordAdmin, isCoordAdminUser } from "@/lib/coord-admin";
import { TOUR_SURFACE, isLensTreePath } from "@/components/presentation";

function group(id: string): NavGroup {
  const found = GROUPS.find((g) => g.id === id);
  if (!found) throw new Error(`no group ${id}`);
  return found;
}

const labels = (id: string) => group(id).items.map((i) => i.label);
const MEMBER: NavViewer = { isSuperuser: false, isCoordAdmin: false };
const COORD_ADMIN: NavViewer = { isSuperuser: false, isCoordAdmin: true };
// `isCoordAdminUser` counts a superuser as a coord admin, so a real
// superuser viewer carries both.
const SUPERUSER: NavViewer = { isSuperuser: true, isCoordAdmin: true };

const visibleLabels = (id: string, viewer: NavViewer) =>
  group(id)
    .items.filter((i) => navEntryVisibleTo(i, viewer))
    .map((i) => i.label);
const memberLabels = (id: string) => visibleLabels(id, MEMBER);

describe("coordNavModel", () => {
  it("opens with Home, then the five daily destinations, as direct tabs, and the tour after them", () => {
    expect(DIRECT_TABS.map((t) => [t.label, t.href])).toEqual([
      ["Home", "/admin/coord/home"],
      ["Pipeline", "/admin/coord/pipeline"],
      ["Pull Requests", "/admin/coord/prs"],
      ["Gates", "/admin/coord/gates"],
      ["Notifications", "/admin/coord/notifications"],
      ["Action items", "/admin/coord/action-items"],
      ["Tour", "/admin/coord/tour"],
    ]);
  });

  it("offers the tour to every member, in the lens tree the sidebar keeps while presenting", () => {
    // Plan `2026-10-23-console-presentation-spaces` Phase 8: the presenter's
    // way in, one click from anywhere in the console.
    const tour = DIRECT_TABS.find((t) => t.href === "/admin/coord/tour");
    expect(tour?.label).toBe("Tour");
    expect(tour?.testId).toBe("coord-nav-tour");
    expect(navEntryVisibleTo(tour!, MEMBER)).toBe(true);
    expect(isLensTreePath(tour!.href)).toBe(true);
    expect(tour!.href).toBe(TOUR_SURFACE.route);
    const active = findActiveLeaf("/admin/coord/tour");
    expect(active?.group).toBeNull();
    expect(active?.leaf.label).toBe("Tour");
  });

  it("orders the groups Work · Overlord · Merge · Intent · Dev Ops · Access", () => {
    expect(GROUPS.map((g) => g.id)).toEqual([
      "work",
      "overlord",
      "merge",
      "intent",
      "devops",
      "access",
    ]);
    // None is hidden wholesale: each carries something a member may reach.
    expect(GROUPS.filter((g) => g.operatorOnly)).toEqual([]);
  });

  it("keeps agent tooling in Work beside Agents", () => {
    expect(labels("work")).toEqual([
      "Plans",
      "Work Units",
      "Subprojects",
      "Topics",
      "Plan Library Settings",
      "Artifact Library",
      "Plan Candidates",
      "Plan Forks",
      "Plan Follow-ups",
      "Questions",
      "Findings",
      "Dossiers",
      "Operator Touches",
      "Verification",
      "Agents",
      "Unfinished Sessions",
      "Agent Commands",
      "Agent Skills",
      "Prompt Log",
      "History",
      "Lands",
    ]);
  });

  it("leaves Merge with the merge chain only, Gate Clearance included", () => {
    expect(labels("merge")).toEqual([
      "Pull Decisions",
      "Automation Rules",
      "Gate Clearance",
      "Merge Settings",
    ]);
    expect(memberLabels("merge")).not.toContain("Merge Settings");
  });

  it("shows the whole Intent group to a plain member", () => {
    expect(memberLabels("intent")).toEqual([
      "Prompt Documents",
      "Policies",
      "Decision Policies",
      "Policy Edit Review",
      "Taste Inbox",
    ]);
  });

  it("gives a member exactly Overview and CI under Dev Ops", () => {
    expect(memberLabels("devops")).toEqual(["Overview", "CI"]);
    expect(labels("devops")).toEqual([
      "Overview",
      "CI",
      "UI Bridge",
      "Computers",
      "Spawns",
      "Session load",
      "Trees",
      "Launch session",
      "Maintenance",
      "Test Targets",
      "Migrations",
      "Deploys",
      "Releases",
      "Git Ops",
      "Federation",
      "Memory",
      "Onboarding",
      "Onboarding Status",
    ]);
  });

  it("gates Computers on coord tenant admin — the same gate as its proxies", () => {
    const computers = group("devops").items.find(
      (i) => i.label === "Computers"
    );
    expect(computers?.coordAdminOnly).toBe(true);
    expect(computers?.operatorOnly).toBeUndefined();
    // Plain member: exactly Overview and CI (resolved Q3, extended by the
    // CI dashboard plan's D1 — both are member reads).
    expect(visibleLabels("devops", MEMBER)).toEqual(["Overview", "CI"]);
    // A coord admin who is NOT staff sees UI Bridge, Computers, Spawns and
    // Session load and nothing operator-only.
    expect(visibleLabels("devops", COORD_ADMIN)).toEqual([
      "Overview",
      "CI",
      "UI Bridge",
      "Computers",
      "Spawns",
      "Session load",
    ]);
    // A superuser sees every Dev Ops member.
    expect(visibleLabels("devops", SUPERUSER)).toEqual(labels("devops"));
  });

  it("gates Spawns on coord tenant admin, and never lets two leaves share the word", () => {
    const items = group("devops").items;
    const spawns = items.find((i) => i.href === "/admin/coord/spawns");
    expect(spawns?.label).toBe("Spawns");
    expect(spawns?.coordAdminOnly).toBe(true);
    expect(spawns?.operatorOnly).toBeUndefined();
    // The launcher keeps its route and its frozen testId under a label that
    // names what it does, so "Spawn" no longer names two pages.
    const launcher = items.find((i) => i.href === "/admin/coord/spawn");
    expect(launcher?.label).toBe("Launch session");
    expect(launcher?.testId).toBe("coord-nav-spawn");
    const spawnWords = items.filter((i) => /\bspawn/i.test(i.label));
    expect(spawnWords.map((i) => i.label)).toEqual(["Spawns"]);
  });

  it("puts Session load beside Spawns, gated on coord tenant admin like its proxies", () => {
    const items = group("devops").items;
    const hrefs = items.map((i) => i.href);
    const load = items.find((i) => i.href === "/admin/coord/session-load");
    expect(load?.label).toBe("Session load");
    expect(load?.testId).toBe("coord-nav-session-load");
    expect(load?.coordAdminOnly).toBe(true);
    expect(load?.operatorOnly).toBeUndefined();
    expect(hrefs.indexOf("/admin/coord/session-load")).toBe(
      hrefs.indexOf("/admin/coord/spawns") + 1
    );
  });

  it("asks admin IN THE ACTIVE TENANT, as require_coord_tenant_admin does", () => {
    const tenants = [
      { id: "t-a", roles: ["admin"] },
      { id: "t-b", roles: ["developer"] },
      { id: "t-old" }, // a backend predating per-tenant roles
    ];
    const unionAdmin = { coord_is_admin: true, is_superuser: false };
    // Admin of A, A active: yes.
    expect(
      isActiveTenantCoordAdmin({
        user: unionAdmin,
        tenants,
        activeTenantId: "t-a",
      })
    ).toBe(true);
    // Admin of A, B active: the union says yes, the gate says no — follow the gate.
    expect(
      isActiveTenantCoordAdmin({
        user: unionAdmin,
        tenants,
        activeTenantId: "t-b",
      })
    ).toBe(false);
    // Roles absent for the active tenant: fall back to the union.
    expect(
      isActiveTenantCoordAdmin({
        user: unionAdmin,
        tenants,
        activeTenantId: "t-old",
      })
    ).toBe(true);
    expect(
      isActiveTenantCoordAdmin({
        user: { coord_is_admin: false, is_superuser: false },
        tenants,
        activeTenantId: "t-old",
      })
    ).toBe(false);
    // A superuser passes whatever the tenant roles say.
    expect(
      isActiveTenantCoordAdmin({
        user: { coord_is_admin: false, is_superuser: true },
        tenants,
        activeTenantId: "t-b",
      })
    ).toBe(true);
  });

  it("keeps the union predicate for what it is", () => {
    expect(
      isCoordAdminUser({ coord_is_admin: true, is_superuser: false })
    ).toBe(true);
    expect(
      isCoordAdminUser({ coord_is_admin: false, is_superuser: true })
    ).toBe(true);
    expect(
      isCoordAdminUser({ coord_is_admin: null, is_superuser: false })
    ).toBe(false);
    expect(isCoordAdminUser(null)).toBe(false);
    // No viewer (auth loading) sees neither restricted class.
    expect(navEntryVisibleTo({ coordAdminOnly: true }, null)).toBe(false);
    expect(navEntryVisibleTo({ operatorOnly: true }, null)).toBe(false);
    expect(navEntryVisibleTo({}, null)).toBe(true);
  });

  it("keeps Access to the console's own pages", () => {
    // Claims and Sessions were cross-links out of the console; they are
    // sidebar items in the Sessions section now.
    expect(group("access").items.map((i) => i.href)).toEqual([
      "/admin/coord/members",
      "/admin/coord/agent-registry",
      "/admin/coord/tenant-policy",
    ]);
  });

  it("offers the UI Bridge dashboard under Dev Ops to a coord admin only — the menu flag; the page gates its unpartitioned read itself", () => {
    const leaf = group("devops").items.find(
      (i) => i.href === "/admin/coord/ui-bridge"
    );
    expect(leaf?.label).toBe("UI Bridge");
    expect(leaf?.testId).toBe("coord-nav-ui-bridge");
    expect(leaf?.coordAdminOnly).toBe(true);
    expect(leaf?.operatorOnly).toBeUndefined();
    expect(visibleLabels("devops", MEMBER)).not.toContain("UI Bridge");
    expect(visibleLabels("devops", COORD_ADMIN)).toContain("UI Bridge");
    expect(findActiveLeaf("/admin/coord/ui-bridge")?.group?.id).toBe("devops");
  });

  it("has unique testIds and no prefix-matched href that prefixes another", () => {
    const leaves = [...DIRECT_TABS, ...GROUPS.flatMap((g) => g.items)];
    expect(new Set(leaves.map((l) => l.testId)).size).toBe(leaves.length);
    for (const a of leaves) {
      // An `exactMatch` leaf never matches `href + "/…"`, so a longer href
      // under it cannot double-highlight.
      if (a.exactMatch) continue;
      for (const b of leaves) {
        if (a === b) continue;
        expect(b.href.startsWith(a.href + "/")).toBe(false);
      }
    }
  });

  it("keeps the overlord's four pages in one group, in the order a reader needs them", () => {
    expect(
      group("overlord").items.map((i) => [i.label, i.href, i.testId])
    ).toEqual([
      ["Activity", "/admin/coord/overlord", "coord-nav-overlord-ledger"],
      ["Rules", "/admin/coord/overlord/rules", "coord-nav-overlord-rules"],
      [
        "Training",
        "/admin/coord/overlord/training",
        "coord-nav-overlord-training",
      ],
      ["Session Flow", "/admin/coord/overlord/flow", "coord-nav-overlord-flow"],
    ]);
  });

  it("shows every member the overlord's four pages", () => {
    expect(memberLabels("overlord")).toEqual(labels("overlord"));
  });

  it("lights exactly one of the overlord's pages, and none for the old address of a correction", () => {
    const lit = (path: string) =>
      group("overlord")
        .items.filter((i) => isLeafActive(path, i))
        .map((i) => i.label);
    expect(lit("/admin/coord/overlord")).toEqual(["Activity"]);
    expect(lit("/admin/coord/overlord/rules")).toEqual(["Rules"]);
    expect(lit("/admin/coord/overlord/training")).toEqual(["Training"]);
    expect(lit("/admin/coord/overlord/flow")).toEqual(["Session Flow"]);
    expect(findActiveLeaf("/admin/coord/overlord/label")).toBeNull();
  });

  describe("findActiveLeaf", () => {
    it("finds a direct tab with no group", () => {
      const active = findActiveLeaf("/admin/coord/gates");
      expect(active?.group).toBeNull();
      expect(active?.leaf.label).toBe("Gates");
    });

    it("finds a grouped page and its detail routes", () => {
      expect(findActiveLeaf("/admin/coord/plans/x")?.leaf.label).toBe("Plans");
      expect(findActiveLeaf("/admin/coord/plans/x")?.group?.id).toBe("work");
    });

    it("does not let /admin/coord/agent-registry claim a Work page", () => {
      const active = findActiveLeaf("/admin/coord/agent-registry");
      expect(active?.group?.id).toBe("access");
      expect(active?.leaf.label).toBe("Agent Registry");
    });

    it("returns null off the console's pages", () => {
      expect(findActiveLeaf("/admin/coord")).toBeNull();
      expect(findActiveLeaf("/sessions")).toBeNull();
    });
  });
});
