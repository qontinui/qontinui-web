import { describe, expect, it } from "vitest";
import {
  DEFAULT_VIEW,
  dossierHref,
  dossierViewHref,
  parseDossierView,
  type DossierView,
} from "./dossierDeepLink";

describe("dossierDeepLink", () => {
  it("the bare address is the default view", () => {
    expect(parseDossierView("")).toEqual(DEFAULT_VIEW);
    expect(dossierViewHref(DEFAULT_VIEW)).toBe("/admin/coord/dossiers");
  });

  it("every view the page writes reads back as itself", () => {
    const views: Partial<DossierView>[] = [
      { tab: "all" },
      { tab: "shipped", seen: "60" },
      { q: "a b" },
      { seen: "all" },
      { readiness: ["ready_for_pvi"] },
      { sort: "slug", order: "desc" },
      { tab: "fixing", seen: "all", q: "x", readiness: ["a", "b"] },
    ];
    for (const change of views) {
      const view = { ...DEFAULT_VIEW, ...change };
      expect(parseDossierView(dossierViewHref(view).split("?")[1]!)).toEqual(
        view
      );
    }
  });

  it("an exact slug, trimmed, is not narrowed by state or age", () => {
    const view = parseDossierView("?slug=%20a-b%20");
    expect(view).toEqual({
      ...DEFAULT_VIEW,
      slug: "a-b",
      tab: "all",
      seen: "all",
    });
    expect(parseDossierView("?slug=").slug).toBeNull();
  });

  it("the older no-plan preset keeps its meaning", () => {
    expect(parseDossierView("?preset=no-plan")).toEqual({
      ...DEFAULT_VIEW,
      tab: "none",
      seen: "all",
      readiness: ["ready_for_pvi"],
    });
    const over = parseDossierView(
      "?preset=no-plan&sort=last_seen&order=asc&readiness=none"
    );
    expect(over).toMatchObject({
      tab: "none",
      readiness: ["none"],
      sort: "last_seen",
      order: "asc",
    });
  });

  it("older state links open the tab that holds them all, else All", () => {
    const tab = (s: string) => parseDossierView(s).tab;
    expect(tab("?remediation_state=in_progress")).toBe("fixing");
    expect(tab("?remediation_state=draft&remediation_state=vetted")).toBe(
      "planned"
    );
    expect(tab("?remediation_state=draft&remediation_state=shipped")).toBe(
      "all"
    );
    expect(tab("?readiness=a")).toBe("all");
    expect(tab("?sort=slug")).toBe("all");
  });

  it("older links keep their order: newest sighting first, and descending", () => {
    expect(parseDossierView("?readiness=a")).toMatchObject({
      sort: "last_seen",
      order: "desc",
    });
    expect(parseDossierView("?order=asc")).toMatchObject({
      sort: "last_seen",
      order: "asc",
    });
    expect(parseDossierView("?sort=slug")).toMatchObject({
      sort: "slug",
      order: "desc",
    });
  });

  it("repeated words are read once; values the page does not know are dropped", () => {
    const view = parseDossierView(
      "?readiness=a&readiness=a&readiness=b&remediation_state=bogus&sort=nope&order=sideways&tab=x&seen=3"
    );
    expect(view.readiness).toEqual(["a", "b"]);
    expect(view.tab).toBe("all");
    expect(view.sort).toBe("last_seen");
    expect(view.order).toBe("desc");
    expect(view.seen).toBe("all");
  });

  it("dossierHref encodes the slug and round-trips", () => {
    const href = dossierHref("a b/c");
    expect(href).toBe("/admin/coord/dossiers?slug=a%20b%2Fc");
    expect(parseDossierView(href.split("?")[1]!).slug).toBe("a b/c");
  });
});
