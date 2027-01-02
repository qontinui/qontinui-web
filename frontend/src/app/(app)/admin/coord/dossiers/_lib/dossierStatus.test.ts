import { describe, expect, it } from "vitest";
import { paletteDisagreements } from "@/components/console/attention";
import {
  DOSSIER_ATTENTION_BY_REMEDIATION,
  DOSSIER_STATUS_PALETTE,
  DOSSIER_TABS,
  REMEDIATION_STATES,
  countMark,
  countSentence,
  dayText,
  daysBack,
  deriveDossierStatus,
  deriveDossiersHeadline,
  dossierName,
  dossierTab,
  fixPlan,
  openPlan,
  readinessLabel,
  readinessOptions,
  remediationKindOf,
  seenAgo,
  tabCount,
} from "./dossierStatus";

describe("dossierStatus", () => {
  it("the palette agrees with the attention table", () => {
    expect(
      paletteDisagreements(
        DOSSIER_ATTENTION_BY_REMEDIATION,
        DOSSIER_STATUS_PALETTE
      )
    ).toEqual([]);
  });

  it("covers every state coord serves", () => {
    for (const s of REMEDIATION_STATES) {
      expect(remediationKindOf(s)).toBe(s);
    }
  });

  it("a state newer than this frontend is unrecognised and amber, never calm", () => {
    const status = deriveDossierStatus({ remediation_state: "superseded" });
    expect(status.kind).toBe("unrecognised");
    expect(status.attention).toBe("waiting");
    expect(deriveDossierStatus({ remediation_state: null }).kind).toBe(
      "unrecognised"
    );
  });

  it("unknown is amber and never reads as no plan", () => {
    const unknown = deriveDossierStatus({ remediation_state: "unknown" });
    const none = deriveDossierStatus({ remediation_state: "none" });
    expect(unknown.attention).toBe("waiting");
    expect(none.attention).toBe("none");
    expect(unknown.label).not.toBe(none.label);
    expect(unknown.reason).toMatch(/may exist/);
  });

  it("an unknown fix whose plan is blocked says so", () => {
    const status = deriveDossierStatus({
      remediation_state: "unknown",
      remediations: [{ plan: "p", live_status: "blocked" }],
    });
    expect(status.label).toBe("fix plan blocked");
    expect(status.attention).toBe("waiting");
  });

  it("an unknown fix that is only not planned yet says so", () => {
    const label = (...remediations: object[]) =>
      deriveDossierStatus({ remediation_state: "unknown", remediations }).label;
    const shipped = { plan: "2026-10-03-a", live_status: "shipped" };
    const todo = { plan: "UNPLANNED - do it", live_status: null };
    const lost = { plan: "2026-10-03-b", live_status: null };
    expect(label(shipped, todo)).toBe("part not planned");
    expect(label(shipped, todo, lost)).toBe("fix not known");
    expect(label()).toBe("fix not known");
  });

  it("every state is in exactly one tab beside All", () => {
    const held = DOSSIER_TABS.flatMap((t) => t.states);
    expect([...held].sort()).toEqual([...REMEDIATION_STATES].sort());
  });

  it("a tab sums its states; a state that was not counted is unknown, not zero", () => {
    const all = {
      none: 1,
      draft: 2,
      vetted: 3,
      in_progress: 4,
      shipped: 5,
      closed: 0,
      unknown: 6,
    };
    expect(tabCount(all, dossierTab("planned"))).toBe(5);
    expect(tabCount(all, dossierTab("all"))).toBe(21);
    expect(tabCount({ draft: 2 }, dossierTab("planned"))).toBeNull();
    expect(tabCount(null, dossierTab("none"))).toBeNull();
  });

  it("missing words, counts and dates read as unknown, never a default", () => {
    expect(readinessLabel(null)).toBe("not stated");
    expect(readinessLabel("  ")).toBe("not stated");
    expect(readinessLabel("ready_for_pvi")).toBe("ready to fix");
    expect(readinessLabel("remediated-pending-verification")).toBe(
      "fixed, not checked yet"
    );
    expect(readinessLabel("a_new_word")).toBe("a new word");
    expect(countMark(null)).toBe("count unknown");
    expect(countMark(0)).toBe("seen 0 times");
    expect(countSentence(null)).toMatch(/not recorded/);
    expect(countSentence(1)).toBe("Counted 1 time, by hand");
    expect(dayText(null)).toBeNull();
    expect(dayText("2026-12-27")).toBe("27 Dec 2026");
  });

  it("counts days since a problem was seen", () => {
    const now = Date.parse("2027-01-02T00:30:00Z");
    expect(seenAgo("2027-01-02", now)).toBe("seen today");
    // A day ahead of this clock is not a negative age.
    expect(seenAgo("2027-01-03", now)).toBe("seen today");
    expect(seenAgo("2027-01-01", now)).toBe("seen yesterday");
    expect(seenAgo("2026-12-27", now)).toBe("seen 6d ago");
    expect(seenAgo("soon", now)).toBe("date unknown");
    expect(daysBack(14, now)).toBe("2026-12-19");
  });

  it("splits the title into the name and what is wrong", () => {
    const name = (slug: string | null, title: string) =>
      dossierName({ slug, title });
    expect(name("a-b_c", "DOSSIER a-b_c — it breaks")).toEqual({
      name: "A b c",
      sentence: "it breaks",
    });
    expect(
      name("a-b", "DOSSIER a-b (HEAD 2026-09-07, rev 2) — LANDED: done")
    ).toEqual({ name: "A b", sentence: "LANDED: done" });
    expect(name("a-b", "DOSSIER a-b")).toEqual({ name: "A b", sentence: null });
    expect(name("a-b", "Something else")).toEqual({
      name: "A b",
      sentence: "Something else",
    });
    expect(name(null, "A title")).toEqual({ name: "A title", sentence: null });
  });

  it("links a plan wherever coord holds its work unit, status or none", () => {
    expect(
      fixPlan({ plan: "plans/2026-10-03-x.md", live_status: "draft" })
    ).toMatchObject({
      text: "2026-10-03-x",
      href: "/admin/coord/work-units/2026-10-03-x",
      unplanned: false,
    });
    expect(fixPlan({ plan: "2026-10-03-x", live_status: "" })).toMatchObject({
      href: "/admin/coord/work-units/2026-10-03-x",
      live: "",
    });
    // No work unit: the page would say "not found".
    expect(fixPlan({ plan: "2026-10-03-x", live_status: null })).toMatchObject({
      href: null,
      unplanned: false,
      live: null,
    });
    expect(
      fixPlan({ plan: "UNPLANNED - do it", live_status: null })
    ).toMatchObject({ text: "do it", unplanned: true });
    // A name coord could not find may still be a plan.
    expect(
      fixPlan({ plan: "plans/fix-alerts.md", live_status: null }).unplanned
    ).toBe(false);
    expect(
      fixPlan({ plan: "wire the guard in coord/merge", live_status: null }).text
    ).toBe("wire the guard in coord/merge");
    expect(fixPlan({ plan: " ", live_status: "draft" })).toMatchObject({
      text: "A plan without a name",
      href: null,
    });
  });

  it("opens the unfinished plan that is furthest along", () => {
    const plans = ["shipped", "draft", "in_progress", "vetted"].map((s) =>
      fixPlan({ plan: `2026-10-03-${s}`, live_status: s })
    );
    expect(openPlan(plans)?.text).toBe("2026-10-03-in_progress");
    expect(openPlan(plans.slice(0, 1))).toBeNull();
  });

  it("one stage chip per word, with every stored spelling behind it", () => {
    expect(
      readinessOptions(
        { accumulating: 3, pvi_in_flight: 2, in_remediation: 4 },
        ["folded"]
      )
    ).toEqual([
      {
        label: "being fixed",
        values: ["pvi_in_flight", "in_remediation"],
        count: 6,
      },
      {
        label: "still collecting evidence",
        values: ["accumulating"],
        count: 3,
      },
      { label: "folded", values: ["folded"], count: 0 },
    ]);
    // Not counted: a selected value's count is unknown too.
    expect(readinessOptions(null, ["folded"])[0]?.count).toBeNull();
    expect(
      readinessOptions(null, ["pvi_in_flight", "in_remediation"])[0]?.count
    ).toBeNull();
  });

  describe("deriveDossiersHeadline", () => {
    const counts = {
      none: 2,
      draft: 0,
      vetted: 0,
      in_progress: 0,
      shipped: 1,
      closed: 0,
      unknown: 0,
    };
    const base = {
      failed: false,
      held: false,
      unavailable: false,
      loaded: true,
      counts,
      days: 14 as number | null,
    };

    it("counts what nobody fixes, and says over which days", () => {
      expect(deriveDossiersHeadline(base)).toEqual({
        level: "amber",
        headline:
          "2 recurring problems seen in the last 14 days have no fix planned",
      });
      expect(deriveDossiersHeadline({ ...base, days: null }).headline).toBe(
        "2 recurring problems have no fix planned"
      );
    });

    it("none without a fix, and none at all, are different lines", () => {
      const noNone = { ...counts, none: 0 };
      expect(deriveDossiersHeadline({ ...base, counts: noNone })).toMatchObject(
        {
          level: "green",
          headline: expect.stringMatching(/^Every recurring problem/),
        }
      );
      expect(
        deriveDossiersHeadline({ ...base, counts: { ...noNone, shipped: 0 } })
          .headline
      ).toBe("No recurring problem was seen in the last 14 days");
    });

    it("a fix that is not known, or was dropped, is not called recorded", () => {
      const noNone = { ...counts, none: 0 };
      expect(
        deriveDossiersHeadline({ ...base, counts: { ...noNone, unknown: 3 } })
      ).toMatchObject({
        level: "amber",
        headline: expect.stringMatching(/^Whether 3 recurring problems/),
      });
      expect(
        deriveDossiersHeadline({ ...base, counts: { ...noNone, closed: 2 } })
      ).toMatchObject({
        level: "neutral",
        headline: expect.stringMatching(/2 of them dropped/),
      });
    });

    it("a search result is information only", () => {
      expect(
        deriveDossiersHeadline({ ...base, narrowed: { count: 4 } }).level
      ).toBe("neutral");
    });

    it("loading is information only, no fault", () => {
      expect(
        deriveDossiersHeadline({ ...base, loaded: false, counts: null }).level
      ).toBe("neutral");
    });

    it("every shape of not knowing is amber", () => {
      for (const unread of [
        { counts: null },
        { unavailable: true },
        { failed: true },
        { failed: true, held: true },
        { narrowed: { count: null } },
      ]) {
        expect(deriveDossiersHeadline({ ...base, ...unread }).level).toBe(
          "amber"
        );
      }
    });
  });
});
