/**
 * Unit tests for the `/admin/coord/findings` derivations.
 *
 * Plan `2026-09-15-the-console-names-a-finding-it-cannot-open`, Phase 2.
 *
 * The three properties worth pinning, because each is a claim the page makes
 * on screen and each was wrong in an obvious first draft:
 *
 *  - a DOSSIER HEAD is not "expiring". Its TTL is a hundred years, so any
 *    classifier that reports a countdown reports one for every durable row in
 *    the store;
 *  - an EXPIRED row is FOUND, not missing — coord serves a by-id read past
 *    `expires_at`, and the banner has to say so rather than fall through to
 *    "no such finding";
 *  - `loading` OUTRANKS the not-found arm, so the first render of a deep link
 *    cannot tell the operator his finding does not exist.
 */

import { describe, expect, it } from "vitest";
import { paletteDisagreements } from "@/components/console/attention";

import {
  type CoordFindingRow,
  type FindingsUnavailableKind,
  DURABLE_HORIZON_MS,
  FINDING_ATTENTION_BY_RETENTION,
  FINDING_STATUS_PALETTE,
  deriveFindingStatus,
  deriveFindingsBound,
  deriveFindingsHealth,
  dossierSlug,
  findingHref,
  findingLinkNotice,
  isExpired,
  isFindingId,
  isFindingsUnavailableSevere,
  linkedRowFrom,
  retentionOf,
  triageFilterCaveat,
  triageOf,
  triageSentence,
} from "./findingStatus";

const NOW = Date.parse("2026-09-18T12:00:00Z");

function row(over: Partial<CoordFindingRow> = {}): CoordFindingRow {
  return {
    finding_id: "fec41291-67ed-4cf8-b331-888ad1126b45",
    title: "A created document sends no notice",
    body: "The console printed the uuid and nothing could open it.",
    kind: "observation",
    topic: "prompt-documents",
    scope: "tenant",
    resource_keys: ["repo:qontinui-web"],
    artifact_refs: null,
    author_session: "session:9f1e",
    created_at: "2026-09-15T09:00:00Z",
    expires_at: "2026-09-29T09:00:00Z",
    triaged_at: null,
    triaged_by: null,
    supersedes: null,
    tenant_id: null,
    ...over,
  };
}

describe("retentionOf", () => {
  it("classifies a fortnight-long finding as in-retention", () => {
    expect(retentionOf(row(), NOW)).toBe("expiring");
  });

  it("classifies a DOSSIER HEAD as durable, not as expiring", () => {
    // The whole point. A dossier head carries a 100-year TTL, so a classifier
    // that keyed on "has an expiry" would put every durable row in the store
    // on a countdown.
    const head = row({ kind: "dossier", expires_at: "2126-09-15T09:00:00Z" });
    expect(retentionOf(head, NOW)).toBe("durable");
    expect(isExpired(head, NOW)).toBe(false);
  });

  it("keys on the DISTANCE, not on the kind", () => {
    // Mutation: a durable expiry on a row that is NOT a dossier is still
    // durable, and a fortnight-long expiry on a row that IS one is not. A
    // `kind === "dossier"` predicate fails both halves, and it would also put
    // the enum in the derivation R8 keeps it out of.
    expect(retentionOf({ expires_at: "2126-09-15T09:00:00Z" }, NOW)).toBe(
      "durable"
    );
    expect(
      retentionOf(
        { expires_at: new Date(NOW + 5 * 86_400_000).toISOString() },
        NOW
      )
    ).toBe("expiring");
  });

  it("puts the boundary exactly at the durable horizon", () => {
    expect(
      retentionOf(
        { expires_at: new Date(NOW + DURABLE_HORIZON_MS).toISOString() },
        NOW
      )
    ).toBe("durable");
    expect(
      retentionOf(
        { expires_at: new Date(NOW + DURABLE_HORIZON_MS - 1000).toISOString() },
        NOW
      )
    ).toBe("expiring");
  });

  it("calls a lapsed expiry expired, and the boundary is inclusive", () => {
    expect(retentionOf({ expires_at: "2026-09-01T00:00:00Z" }, NOW)).toBe(
      "expired"
    );
    expect(retentionOf({ expires_at: new Date(NOW).toISOString() }, NOW)).toBe(
      "expired"
    );
  });

  it("reads an absent or unparseable expiry as UNKNOWN, never as permanent", () => {
    // `silent-empty-is-unknown`, applied to a timestamp. Calling a missing
    // expiry "never expires" would be the most reassuring possible reading of
    // a field the store declined to serve.
    expect(retentionOf({ expires_at: null }, NOW)).toBe("unknown");
    expect(retentionOf({ expires_at: undefined }, NOW)).toBe("unknown");
    expect(retentionOf({ expires_at: "not a date" }, NOW)).toBe("unknown");
  });
});

describe("deriveFindingStatus", () => {
  it("renders a LABEL, never the retention enum", () => {
    const status = deriveFindingStatus(row(), NOW);
    expect(status.kind).toBe("expiring");
    expect(status.label).not.toBe("expiring");
    expect(status.label).toMatch(/kept for now/i);
    expect(status.reason).toBeTruthy();
  });

  it("says a durable row is KEPT rather than counting down", () => {
    const status = deriveFindingStatus(
      row({ expires_at: "2126-09-15T09:00:00Z" }),
      NOW
    );
    expect(status.label).toMatch(/kept/i);
    expect(status.label).not.toMatch(/expir/i);
  });

  it("gives an expired row a calm attention — it is a fact, not a demand", () => {
    // R3: nothing on a reader is red or amber-for-backlog. What the expired
    // row owes the operator is a SENTENCE, and it has one.
    const status = deriveFindingStatus(
      row({ expires_at: "2026-09-01T00:00:00Z" }),
      NOW
    );
    expect(status.attention).toBe("none");
    expect(status.reason).toMatch(/past its keep-until date/i);
  });

  it("floors an unknown retention at amber, never at calm", () => {
    expect(deriveFindingStatus(row({ expires_at: null }), NOW).attention).toBe(
      "waiting"
    );
  });
});

describe("the R3 palette", () => {
  it("agrees with the attention table", () => {
    expect(
      paletteDisagreements(
        FINDING_ATTENTION_BY_RETENTION,
        FINDING_STATUS_PALETTE
      )
    ).toEqual([]);
  });

  it("claims no row on this surface as somebody's action", () => {
    // A reader demands nothing. If a future kind ever does, this assertion is
    // the place that forces the argument rather than letting a red badge
    // appear by accident.
    expect(FINDING_STATUS_PALETTE.authorGlyphKinds.size).toBe(0);
  });
});

describe("dossierSlug / triageOf / triageSentence", () => {
  it("reads the slug the findings steward wrote", () => {
    expect(
      dossierSlug(row({ artifact_refs: { dossier_slug: "worktree-siblings" } }))
    ).toBe("worktree-siblings");
  });

  it("treats a blank or non-string slug as NO route", () => {
    expect(
      dossierSlug(row({ artifact_refs: { dossier_slug: "  " } }))
    ).toBeNull();
    expect(dossierSlug(row({ artifact_refs: { dossier_slug: 7 } }))).toBeNull();
    expect(dossierSlug(row({ artifact_refs: {} }))).toBeNull();
    expect(dossierSlug(row({ artifact_refs: null }))).toBeNull();
  });

  it("ranks routed above triaged above untriaged", () => {
    expect(
      triageOf(
        row({
          artifact_refs: { dossier_slug: "worktree-siblings" },
          triaged_at: "2026-09-16T00:00:00Z",
        })
      )
    ).toBe("routed");
    expect(triageOf(row({ triaged_at: "2026-09-16T00:00:00Z" }))).toBe(
      "triaged"
    );
    expect(triageOf(row())).toBe("untriaged");
  });

  it("names the dossier and the steward in one sentence", () => {
    const line = triageSentence(
      row({
        artifact_refs: { dossier_slug: "worktree-siblings" },
        triaged_at: "2026-09-16T00:00:00Z",
        triaged_by: "findings-steward",
      })
    );
    expect(line).toMatch(/worktree-siblings/);
    expect(line).toMatch(/findings-steward/);
  });

  it("distinguishes 'read and left to expire' from 'not read yet'", () => {
    expect(triageSentence(row({ triaged_at: "2026-09-16T00:00:00Z" }))).toMatch(
      /not filed in a dossier/i
    );
    expect(triageSentence(row())).toMatch(/has not read it yet/i);
  });
});

describe("triageFilterCaveat", () => {
  it("explains the narrowing ONLY under untriaged-only", () => {
    // Two numbers that disagree with no sentence between them is the defect.
    const line = triageFilterCaveat(false);
    expect(line).toMatch(/dossiers/i);
    expect(line).toMatch(/other tenants/i);
    expect(triageFilterCaveat(true)).toBeNull();
    expect(triageFilterCaveat(null)).toBeNull();
  });
});

describe("findingHref", () => {
  it("is the deep link the landed-write feed points at", () => {
    expect(findingHref("abc-123")).toBe("/admin/coord/findings?id=abc-123");
    expect(findingHref("a b/c")).toBe("/admin/coord/findings?id=a%20b%2Fc");
  });
});

describe("findingLinkNotice", () => {
  it("does NOT say 'not found' on the first render", () => {
    // `loading` outranks the fallback and short-circuits. The operator arrived
    // by clicking a link; telling him it is missing before anything was
    // fetched is the unknown-reported-as-fact failure this banner exists to
    // avoid.
    const line = findingLinkNotice({ found: false, loading: true });
    expect(line).toMatch(/looking for/i);
    expect(line).not.toMatch(/no finding/i);
    expect(line).not.toMatch(/another tenant/i);
  });

  it("outranks loading with found — the row is on screen", () => {
    expect(findingLinkNotice({ found: true, loading: true })).toMatch(
      /open below/i
    );
  });

  it("keeps EXPIRED and NOT FOUND as distinct arms", () => {
    // The mutation that matters: an expired row IS found. Folding the two
    // would report a row the operator can read, one element below, as one
    // that does not exist.
    const expired = findingLinkNotice({
      found: true,
      expired: true,
      loading: false,
    });
    const missing = findingLinkNotice({ found: false, loading: false });
    expect(expired).toMatch(/open below/i);
    expect(expired).toMatch(/past its keep-until date/i);
    expect(missing).not.toMatch(/open below/i);
    expect(missing).toMatch(/another tenant/i);
    expect(expired).not.toEqual(missing);
  });

  it("does not call a live row expired", () => {
    const live = findingLinkNotice({
      found: true,
      expired: false,
      loading: false,
    });
    expect(live).toMatch(/open below/i);
    expect(live).not.toMatch(/keep-until/i);
  });

  it("blames the read, not the id, when the look-up failed", () => {
    const line = findingLinkNotice({
      found: false,
      loading: false,
      error: true,
    });
    expect(line).toMatch(/read failed/i);
    expect(line).not.toMatch(/another tenant/i);
  });

  it("outranks every failure arm with unavailability", () => {
    // With no findings surface there is no store for the id to be absent
    // FROM, so "no such finding" would report a deployment state as a fact
    // about this id.
    const line = findingLinkNotice({
      found: false,
      loading: false,
      error: true,
      unavailable: true,
    });
    expect(line).toMatch(/unknown/i);
    expect(line).not.toMatch(/another tenant/i);
  });

  it("does not call an unprovisioned store 'not answering'", () => {
    // `unprovisioned` is coord ANSWERING that its store is not provisioned;
    // every other kind, and a missing one, keeps the not-answering sentence.
    const unprovisioned = findingLinkNotice({
      found: false,
      loading: false,
      unavailable: true,
      unavailableKind: "unprovisioned",
    });
    expect(unprovisioned).toMatch(/not provisioned/i);
    expect(unprovisioned).not.toMatch(/not answering/i);
    expect(unprovisioned).toMatch(/unknown/i);
    for (const unavailableKind of [
      "not_deployed",
      "unreachable",
      null,
    ] as (FindingsUnavailableKind | null)[]) {
      expect(
        findingLinkNotice({
          found: false,
          loading: false,
          unavailable: true,
          unavailableKind,
        })
      ).toMatch(/not answering/i);
    }
  });

  it("names a malformed link first, above every other arm", () => {
    // A mangled id was never looked up, so found / loading / failed / absent
    // are all claims about a read that did not happen.
    for (const state of [
      { found: false, loading: true },
      { found: false, loading: false, error: true },
      { found: false, loading: false, unavailable: true },
      { found: false, loading: false },
    ]) {
      const line = findingLinkNotice({ ...state, invalid: true });
      expect(line).toMatch(/not a finding id/i);
      expect(line).not.toMatch(/looking for|read failed|another tenant/i);
    }
    expect(findingLinkNotice({ found: false, loading: false })).not.toMatch(
      /not a finding id/i
    );
  });

  it("says a failed read can be retried from the refresh control", () => {
    expect(
      findingLinkNotice({ found: false, loading: false, error: true })
    ).toMatch(/refresh to retry/i);
  });

  it("names a superseded head among the not-found explanations", () => {
    // The by-id read keeps hiding a head that a correction superseded; the
    // sentence must not claim the id belongs to another tenant or to nothing.
    expect(findingLinkNotice({ found: false, loading: false })).toMatch(
      /superseded by a correction/i
    );
  });

  it("explains a linked row that the filters exclude, and only then", () => {
    const outside = findingLinkNotice({
      found: true,
      loading: false,
      outsideFilters: true,
    });
    expect(outside).toMatch(/open below/i);
    expect(outside).toMatch(/leaves it out of the list/i);
    expect(
      findingLinkNotice({ found: true, loading: false, outsideFilters: false })
    ).not.toMatch(/leaves it out of the list/i);
  });

  it("never claims 'outside the filters' for a row beyond a full page", () => {
    const beyond = findingLinkNotice({
      found: true,
      loading: false,
      beyondLoadedPage: true,
    });
    expect(beyond).toMatch(/not among the findings loaded/i);
    expect(beyond).not.toMatch(/leaves it out of the list/i);
  });

  it("names expiry, not the filters, for an expired row the list leaves out", () => {
    const expired = findingLinkNotice({
      found: true,
      expired: true,
      loading: false,
      outsideFilters: true,
    });
    expect(expired).toMatch(/lists leave it out/i);
    expect(expired).not.toMatch(/leaves it out of the list/i);
  });
});

describe("isFindingId", () => {
  it("accepts a uuid in either case, trimmed, and nothing else", () => {
    expect(isFindingId("fec41291-67ed-4cf8-b331-888ad1126b45")).toBe(true);
    expect(isFindingId(" FEC41291-67ED-4CF8-B331-888AD1126B45 ")).toBe(true);
    expect(isFindingId("fec41291")).toBe(false);
    expect(isFindingId("not-a-uuid")).toBe(false);
    expect(isFindingId("")).toBe(false);
  });
});

describe("isFindingsUnavailableSevere", () => {
  it("treats not_deployed alone as calm", () => {
    expect(isFindingsUnavailableSevere("not_deployed")).toBe(false);
  });

  it("treats unreachable and unprovisioned as severe", () => {
    expect(isFindingsUnavailableSevere("unreachable")).toBe(true);
    expect(isFindingsUnavailableSevere("unprovisioned")).toBe(true);
  });

  it("defaults a missing/unlabelled kind to severe, unlike the proposals queue", () => {
    expect(isFindingsUnavailableSevere(null)).toBe(true);
    expect(isFindingsUnavailableSevere(undefined)).toBe(true);
  });
});

describe("linkedRowFrom", () => {
  const A = "fec41291-67ed-4cf8-b331-888ad1126b45";
  const B = "0f4d1a2b-6c8e-4f10-9a33-2b7c5d8e1f90";

  it("returns the row that IS the id, case-insensitively", () => {
    expect(
      linkedRowFrom([{ finding_id: B }, { finding_id: A }], A.toUpperCase())
    ).toEqual({ finding_id: A });
  });

  it("returns null when the page carries only OTHER rows", () => {
    // A door that ignored `finding_id` still answers with a well-formed page.
    expect(linkedRowFrom([{ finding_id: B }], A)).toBeNull();
    expect(linkedRowFrom([], A)).toBeNull();
  });
});

describe("deriveFindingsBound", () => {
  /** Today's coord: `limit` served, no envelope keys at all. */
  const bare = {
    boundKind: undefined,
    truncated: undefined,
    limit: 50,
    lastPageRows: 50,
    rowsLoaded: 50,
    total: undefined,
  };

  it("takes coord's explicit verdict for each bound_kind", () => {
    expect(deriveFindingsBound({ ...bare, boundKind: "complete" }).kind).toBe(
      "complete"
    );
    expect(deriveFindingsBound({ ...bare, boundKind: "at_least" }).kind).toBe(
      "at_least"
    );
    expect(deriveFindingsBound({ ...bare, boundKind: "unknown" }).kind).toBe(
      "unknown"
    );
  });

  it("never upgrades an explicit 'unknown', even on a SHORT page", () => {
    const b = deriveFindingsBound({
      ...bare,
      boundKind: "unknown",
      truncated: false,
      lastPageRows: 3,
      rowsLoaded: 3,
    });
    expect(b.kind).toBe("unknown");
    expect(b.label).not.toMatch(/\ball\b/);
  });

  it("reads a verdict newer than this frontend as UNKNOWN, not by inference", () => {
    expect(
      deriveFindingsBound({
        ...bare,
        boundKind: "approximately",
        lastPageRows: 3,
        rowsLoaded: 3,
      }).kind
    ).toBe("unknown");
  });

  it("lets an explicit verdict outrank truncated and the short-page inference", () => {
    // coord said complete while the page is FULL — coord knows, the page does not.
    expect(deriveFindingsBound({ ...bare, boundKind: "complete" }).kind).toBe(
      "complete"
    );
    // coord said at_least while the page is SHORT.
    expect(
      deriveFindingsBound({
        ...bare,
        boundKind: "at_least",
        lastPageRows: 2,
        rowsLoaded: 2,
      }).kind
    ).toBe("at_least");
  });

  it("reads truncated: true without a bound_kind as at_least", () => {
    expect(deriveFindingsBound({ ...bare, truncated: true }).kind).toBe(
      "at_least"
    );
  });

  it("reads an absent key on a FULL page as UNKNOWN — a full page proves nothing", () => {
    const b = deriveFindingsBound(bare);
    expect(b.kind).toBe("unknown");
    expect(b.label).toMatch(/UNKNOWN/);
    expect(b.label).not.toMatch(/\ball\b/);
  });

  it("reads explicit truncated: false on a FULL page as UNKNOWN too", () => {
    expect(deriveFindingsBound({ ...bare, truncated: false }).kind).toBe(
      "unknown"
    );
  });

  it("reads an absent key on a SHORT page with a numeric limit as complete", () => {
    const b = deriveFindingsBound({ ...bare, lastPageRows: 7, rowsLoaded: 7 });
    expect(b.kind).toBe("complete");
    expect(b.label).toBe("all 7 shown");
  });

  it("reads an absent limit as UNKNOWN, however short the page", () => {
    for (const limit of [undefined, null]) {
      expect(
        deriveFindingsBound({ ...bare, limit, lastPageRows: 1, rowsLoaded: 1 })
          .kind
      ).toBe("unknown");
    }
  });

  it("judges shortness by the LAST page but counts every row loaded", () => {
    // Three pages walked: 50 + 50 + 12. The last page is short, so the walk
    // reached the end — and the label quotes 112, not the last page's 12.
    const b = deriveFindingsBound({
      ...bare,
      lastPageRows: 12,
      rowsLoaded: 112,
    });
    expect(b.kind).toBe("complete");
    expect(b.label).toBe("all 112 shown");
  });

  it("labels at_least with the rows loaded and a plus", () => {
    expect(
      deriveFindingsBound({ ...bare, truncated: true, rowsLoaded: 100 }).label
    ).toBe("100+ shown — more exist");
  });

  it("carries total only when coord sent a number", () => {
    expect(deriveFindingsBound(bare).total).toBeNull();
    expect(deriveFindingsBound({ ...bare, total: null }).total).toBeNull();
    expect(deriveFindingsBound({ ...bare, total: 240 }).total).toBe(240);
  });
});

describe("deriveFindingsHealth", () => {
  const bound = (over: Partial<Parameters<typeof deriveFindingsBound>[0]>) =>
    deriveFindingsBound({
      boundKind: "complete",
      truncated: false,
      limit: 100,
      lastPageRows: 4,
      rowsLoaded: 4,
      total: null,
      ...over,
    });
  const more = bound({ boundKind: "at_least", truncated: true });
  const base: Parameters<typeof deriveFindingsHealth>[0] = {
    bound: bound({}),
    loaded: true,
    failed: false,
    unavailable: null,
    total: null,
    noun: { one: "finding", many: "findings" },
    shown: 4,
    span: "40 minutes",
    visit: null,
    search: null,
  };
  const visit = { ago: "9 hours", newRows: 2, reached: true };

  it("says 'all' only of a list known to be whole", () => {
    const h = deriveFindingsHealth(base);
    expect(h.level).toBe("neutral");
    expect(h.headline).toBe("4 findings, all that are kept");
    expect(h.readIsCurrent).toBe(true);
    expect(deriveFindingsHealth({ ...base, bound: more }).headline).toBe(
      "4 findings from the last 40 minutes"
    );
  });

  it("is amber when whether more exist is unknown", () => {
    const h = deriveFindingsHealth({
      ...base,
      bound: bound({ boundKind: "unknown" }),
    });
    expect(h.level).toBe("amber");
    expect(h.detail).toMatch(/unknown/i);
    expect(h.headline).not.toMatch(/all/);
  });

  it("counts new ones only when the loaded ones reach back to the last visit", () => {
    expect(deriveFindingsHealth({ ...base, bound: more, visit }).detail).toBe(
      "2 new since you last looked, 9 hours ago."
    );
    expect(
      deriveFindingsHealth({
        ...base,
        bound: more,
        visit: { ...visit, reached: false },
      }).detail
    ).toMatch(/older new ones are not loaded yet/);
    expect(
      deriveFindingsHealth({ ...base, visit: { ...visit, newRows: 0 } }).detail
    ).toMatch(/^None new/);
  });

  it("adds a total badge only when coord sent a number", () => {
    expect(deriveFindingsHealth(base).badges).toHaveLength(0);
    expect(
      deriveFindingsHealth({ ...base, total: 9 }).badges.map((b) => b.label)
    ).toEqual(["9 in total"]);
  });

  it("dashes the count, in amber and never red, in every not-known state", () => {
    for (const input of [
      { ...base, bound: null, loaded: false },
      { ...base, failed: true },
      { ...base, loaded: false, failed: true },
      { ...base, unavailable: "coord did not answer" },
    ]) {
      const h = deriveFindingsHealth(input);
      expect(h.badges.map((b) => b.label)).toEqual(["– shown"]);
      expect(h.readIsCurrent).toBe(false);
      expect(h.level).toBe("amber");
    }
  });

  it("separates 'never read' from 'stopped updating'", () => {
    expect(
      deriveFindingsHealth({ ...base, loaded: false, failed: true }).headline
    ).toMatch(/could not read/i);
    expect(deriveFindingsHealth({ ...base, failed: true }).headline).toMatch(
      /stopped updating/i
    );
  });

  describe("with a search", () => {
    const search = { q: "web", exact: "read" as const };

    it("says how far back the words were searched", () => {
      const h = deriveFindingsHealth({ ...base, bound: more, search });
      expect(h.level).toBe("neutral");
      expect(h.headline).toBe("4 findings found for “web”");
      expect(h.detail).toMatch(/searched back 40 minutes/);
      expect(h.detail).toMatch(/older ones filed/);
    });

    it("is not green when nothing was found in a part of the store", () => {
      const nothing = { ...base, shown: 0, search };
      expect(deriveFindingsHealth({ ...nothing, bound: more }).level).toBe(
        "amber"
      );
      expect(deriveFindingsHealth(nothing).level).toBe("neutral");
    });

    it("never claims everything under the name when coord held some back", () => {
      const h = deriveFindingsHealth({
        ...base,
        bound: more,
        search: { q: "web", exact: "partial" },
      });
      expect(h.detail).toMatch(/only the newest/);
      expect(h.detail).not.toMatch(/older ones filed/);
    });

    it("does not promise older ones when none were found", () => {
      const h = deriveFindingsHealth({
        ...base,
        bound: more,
        search: { q: "web", exact: "nothing" },
      });
      expect(h.detail).not.toMatch(/filed/);
    });

    it("is amber when the read by exact name failed", () => {
      const h = deriveFindingsHealth({
        ...base,
        bound: more,
        search: { q: "web", exact: "failed" },
      });
      expect(h.level).toBe("amber");
      expect(h.detail).toMatch(/could not be read/);
    });
  });
});
