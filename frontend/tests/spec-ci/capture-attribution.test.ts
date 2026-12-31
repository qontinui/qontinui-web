import { describe, expect, it } from "vitest";

import {
  type Attributed,
  type AttributionCtx,
  assignToIssuer,
  createEntryCursor,
  createIssuingContextTracker,
  createRequestAttributor,
  createSinkAttribution,
  findingGates,
  findingVerdict,
  formatAttribution,
  formatHandBack,
  groupTailByIssuer,
  MAX_REPROBED_DRAIN_PASSES,
  runBoundedDrain,
  UNATTRIBUTED,
} from "./capture-attribution";
import { routeFindings } from "./crawl-resample";

interface Entry extends Attributed {
  id: string;
}

let nextId = 0;
const entry = (specId: string): Entry => ({ specId, id: `e${nextId++}` });

/** A live context the test switches the way the harness does. */
function liveContext(specId: string, transitionId = "crawl"): AttributionCtx {
  return { specId, transitionId };
}

describe("createIssuingContextTracker", () => {
  it("stamps the previous route's late request with the previous route", () => {
    const ctx = liveContext("crawl:/a");
    const tracker = createIssuingContextTracker(() => ctx);
    tracker.documentCommitted();
    // The harness switches, but /b has not committed: /a's poller still runs.
    ctx.specId = "crawl:/b";
    expect(tracker.issuedIn(false).specId).toBe("crawl:/a");
  });

  it("stamps the navigation request itself with the new route", () => {
    const ctx = liveContext("crawl:/a");
    const tracker = createIssuingContextTracker(() => ctx);
    tracker.documentCommitted();
    ctx.specId = "crawl:/b";
    expect(tracker.issuedIn(true).specId).toBe("crawl:/b");
  });

  it("stamps the new document's requests with the new route once it commits", () => {
    const ctx = liveContext("crawl:/a");
    const tracker = createIssuingContextTracker(() => ctx);
    tracker.documentCommitted();
    ctx.specId = "crawl:/b";
    tracker.documentCommitted();
    expect(tracker.issuedIn(false).specId).toBe("crawl:/b");
  });

  it("uses a copy of the live context before any document has committed", () => {
    const ctx = liveContext("crawl:/a");
    const tracker = createIssuingContextTracker(() => ctx);
    const stamped = tracker.issuedIn(false);
    expect(stamped).toEqual(ctx);
    ctx.specId = "crawl:/b";
    expect(stamped.specId).toBe("crawl:/a");
  });

  it("keeps the live transitionId within one spec that does not navigate", () => {
    const ctx = liveContext("digital-twin", "initial-load");
    const tracker = createIssuingContextTracker(() => ctx);
    tracker.documentCommitted();
    ctx.transitionId = "open-panel";
    expect(tracker.issuedIn(false)).toEqual({
      specId: "digital-twin",
      transitionId: "open-panel",
    });
  });

  it("stamps the last spec's late request with that spec when the crawl starts", () => {
    const ctx = liveContext("last-spec", "initial-load");
    const tracker = createIssuingContextTracker(() => ctx);
    tracker.documentCommitted();
    ctx.specId = "crawl:/first";
    ctx.transitionId = "crawl";
    expect(tracker.issuedIn(false)).toEqual({
      specId: "last-spec",
      transitionId: "initial-load",
    });
  });

  it("stamps an idle page's request with its own spec while an unauth spec runs elsewhere", () => {
    const ctx = liveContext("spec-x", "initial-load");
    const sharedPage = createIssuingContextTracker(() => ctx);
    const unauthPage = createIssuingContextTracker(() => ctx);
    sharedPage.documentCommitted();
    ctx.specId = "login";
    unauthPage.documentCommitted();
    expect(sharedPage.issuedIn(false).specId).toBe("spec-x");
    expect(unauthPage.issuedIn(false).specId).toBe("login");
  });
});

describe("createRequestAttributor", () => {
  it("attributes a response to the context its request went out under", () => {
    const ctx = liveContext("crawl:/a");
    const attributor = createRequestAttributor<object>(() => ctx);
    const request = {};
    attributor.noteRequest(request, { isMainNavigation: false });
    // The harness moves on to the next route before the response arrives.
    ctx.specId = "crawl:/b";
    expect(attributor.ctxFor(request).specId).toBe("crawl:/a");
  });

  it("snapshots the context, so a later change does not reach a noted request", () => {
    const ctx = liveContext("crawl:/a");
    const attributor = createRequestAttributor<object>(() => ctx);
    const request = {};
    attributor.noteRequest(request, { isMainNavigation: false });
    ctx.transitionId = "t1";
    expect(attributor.ctxFor(request).transitionId).toBe("crawl");
  });

  it("falls back to the current context for a request it never saw", () => {
    const ctx = liveContext("crawl:/b");
    const attributor = createRequestAttributor<object>(() => ctx);
    expect(attributor.ctxFor({}).specId).toBe("crawl:/b");
  });

  it("attributes a request issued after the switch to the committed document", () => {
    const ctx = liveContext("crawl:/a");
    const attributor = createRequestAttributor<object>(() => ctx);
    attributor.documentCommitted();
    ctx.specId = "crawl:/b";
    const poll = {};
    const navigation = {};
    attributor.noteRequest(poll, { isMainNavigation: false });
    attributor.noteRequest(navigation, { isMainNavigation: true });
    attributor.documentCommitted();
    expect(attributor.ctxFor(poll).specId).toBe("crawl:/a");
    expect(attributor.ctxFor(navigation).specId).toBe("crawl:/b");
  });

  it("gives a document that commits late to the page that requested it", () => {
    const ctx = liveContext("spec-x", "initial-load");
    const attributor = createRequestAttributor<object>(() => ctx);
    attributor.noteRequest({}, { isMainNavigation: true });
    // spec-x's goto times out; the harness moves on, then the document commits.
    ctx.specId = "spec-y";
    attributor.documentCommitted();
    const poll = {};
    attributor.noteRequest(poll, { isMainNavigation: false });
    expect(attributor.ctxFor(poll).specId).toBe("spec-x");
    expect(attributor.stampNow().specId).toBe("spec-x");
  });

  it("keeps a redirect with the request it came from", () => {
    const ctx = liveContext("spec-x", "initial-load");
    const attributor = createRequestAttributor<object>(() => ctx);
    const first = {};
    const redirect = {};
    attributor.noteRequest(first, { isMainNavigation: true });
    ctx.specId = "spec-y";
    attributor.noteRequest(redirect, {
      isMainNavigation: true,
      redirectedFrom: first,
    });
    attributor.documentCommitted();
    expect(attributor.ctxFor(redirect).specId).toBe("spec-x");
    expect(attributor.stampNow().specId).toBe("spec-x");
  });

  it("keeps the document's owner across a pushState made after the switch", () => {
    const ctx = liveContext("spec-x", "initial-load");
    const attributor = createRequestAttributor<object>(() => ctx);
    attributor.noteRequest({}, { isMainNavigation: true });
    attributor.documentCommitted();
    // An unauth spec runs on its own page, so this one is not navigated.
    ctx.specId = "login";
    attributor.documentCommitted();
    expect(attributor.stampNow().specId).toBe("spec-x");
  });

  it("stamps a console event with the committed document too", () => {
    const ctx = liveContext("crawl:/a");
    const attributor = createRequestAttributor<object>(() => ctx);
    attributor.documentCommitted();
    ctx.specId = "crawl:/b";
    expect(attributor.stampNow().specId).toBe("crawl:/a");
    attributor.documentCommitted();
    expect(attributor.stampNow().specId).toBe("crawl:/b");
  });
});

describe("assignToIssuer", () => {
  const registered = new Set(["crawl:/a", "crawl:/b"]);

  it("keeps the current route's own entries with it", () => {
    const own = entry("crawl:/c");
    const { current, late } = assignToIssuer([own], "crawl:/c", registered);
    expect(current).toEqual([own]);
    expect(late.size).toBe(0);
  });

  it("hands an earlier route's late entry back to that route, never dropping it", () => {
    // Spec CI run 48795118014: a registry 502 issued under
    // /admin/coord/agent-registry was delivered while /admin/coord/agent-skills
    // was current.
    const fromA = entry("crawl:/a");
    const fromB = entry("crawl:/b");
    const own = entry("crawl:/c");
    const { current, late } = assignToIssuer(
      [fromA, own, fromB],
      "crawl:/c",
      registered
    );
    expect(current).toEqual([own]);
    expect(late.get("crawl:/a")).toEqual([fromA]);
    expect(late.get("crawl:/b")).toEqual([fromB]);
    // Every entry lands somewhere.
    expect(current.length + [...late.values()].flat().length).toBe(3);
  });

  it("keeps an entry whose issuer took no window on the current route", () => {
    const unattributed = entry(UNATTRIBUTED);
    const { current, late } = assignToIssuer(
      [unattributed],
      "crawl:/c",
      registered
    );
    expect(current).toEqual([unattributed]);
    expect(late.size).toBe(0);
  });

  it("hands a spec issuer's late entry back to that spec when the crawl is current", () => {
    const fromSpec = entry("digital-twin");
    const { current, late } = assignToIssuer(
      [fromSpec],
      "crawl:/c",
      new Set([...registered, "digital-twin"])
    );
    expect(current).toEqual([]);
    expect(late.get("digital-twin")).toEqual([fromSpec]);
  });

  it("treats every registered issuer as late when no page is current", () => {
    const fromB = entry("crawl:/b");
    const unattributed = entry(UNATTRIBUTED);
    const { current, late } = assignToIssuer(
      [fromB, unattributed],
      null,
      registered
    );
    expect(late.get("crawl:/b")).toEqual([fromB]);
    expect(current).toEqual([unattributed]);
  });
});

describe("groupTailByIssuer", () => {
  const registered = new Set(["digital-twin", "crawl:/a", "crawl:/b"]);

  it("hands a tail entry back to the crawl route that issued it", () => {
    const fromA = entry("crawl:/a");
    const groups = groupTailByIssuer([fromA], "crawl:/b", registered);
    expect([...groups]).toEqual([["crawl:/a", [fromA]]]);
  });

  it("hands a spec's tail entry back to that spec, not to the last crawl route", () => {
    const fromSpec = entry("digital-twin");
    const groups = groupTailByIssuer([fromSpec], "crawl:/b", registered);
    expect([...groups]).toEqual([["digital-twin", [fromSpec]]]);
  });

  it("gives an entry whose issuer took no window to the last route", () => {
    const unattributed = entry(UNATTRIBUTED);
    const groups = groupTailByIssuer([unattributed], "crawl:/b", registered);
    expect([...groups]).toEqual([["crawl:/b", [unattributed]]]);
  });

  it("merges the last route's own late entries with the no-issuer ones", () => {
    const fromB = entry("crawl:/b");
    const unattributed = entry(UNATTRIBUTED);
    const fromA = entry("crawl:/a");
    const groups = groupTailByIssuer(
      [fromB, unattributed, fromA],
      "crawl:/b",
      registered
    );
    expect(groups.get("crawl:/a")).toEqual([fromA]);
    expect(groups.get("crawl:/b")).toEqual([fromB, unattributed]);
    // Every entry lands in exactly one group.
    expect([...groups.values()].flat()).toHaveLength(3);
  });

  it("returns no groups when nothing arrived after the last route", () => {
    expect(groupTailByIssuer([], "crawl:/b", registered).size).toBe(0);
  });
});

describe("createEntryCursor", () => {
  it("puts every entry in exactly one window across interleaved pushes", () => {
    const sink: string[] = ["warm-up"];
    const cursor = createEntryCursor(sink);
    const windows: string[][] = [];
    windows.push(cursor.next());
    sink.push("a", "b");
    windows.push(cursor.next());
    windows.push(cursor.next());
    sink.push("c");
    windows.push(cursor.next());
    expect(windows).toEqual([["warm-up"], ["a", "b"], [], ["c"]]);
    expect(cursor.consumed()).toBe(sink.length);
  });
});

/** An attribution over a fresh sink, with owners that record what they get. */
function harness(reprobe?: (e: Entry[]) => Promise<Entry[]>) {
  const sink: Entry[] = [];
  const attribution = createSinkAttribution<Entry>(
    sink,
    reprobe &&
      (async (entries) => {
        const kept = await reprobe(entries);
        return { kept, dropped: entries.filter((e) => !kept.includes(e)) };
      })
  );
  const received = new Map<string, Array<{ e: Entry; during: string }>>();
  const own = (specId: string): void => {
    received.set(specId, []);
    attribution.registerOwner(specId, (entries, during) => {
      received.get(specId)!.push(...entries.map((e) => ({ e, during })));
    });
  };
  const push = (specId: string): Entry => {
    const e = entry(specId);
    sink.push(e);
    return e;
  };
  return { attribution, own, push, received };
}

// Both sinks run the same code: the server sink with a re-probe, the console
// sink without one.
describe.each([
  ["console sink", undefined],
  ["server sink", async (entries: Entry[]) => entries],
])("createSinkAttribution (%s)", (_name, reprobe) => {
  it("hands a spec's late entry back to it from a crawl route's window", async () => {
    const h = harness(reprobe);
    await h.attribution.takeWindow("digital-twin", "spec digital-twin");
    h.own("digital-twin");
    const late = h.push("digital-twin");
    const own = h.push("crawl:/a");
    expect(await h.attribution.takeWindow("crawl:/a", "crawl /a")).toEqual([
      own,
    ]);
    expect(h.received.get("digital-twin")).toEqual([
      { e: late, during: "crawl /a" },
    ]);
    expect(h.attribution.tally()).toMatchObject({
      captured: 2,
      current: 1,
      handedBack: 1,
      ok: true,
    });
  });

  it("keeps an entry captured before the first spec on that spec", async () => {
    const h = harness(reprobe);
    const warmUp = h.push(UNATTRIBUTED);
    expect(await h.attribution.takeWindow("first", "spec first")).toEqual([
      warmUp,
    ]);
    expect(h.attribution.tally().ok).toBe(true);
  });

  it("discards only the attempt's own entries on a structural retry", async () => {
    const h = harness(reprobe);
    h.own("earlier");
    h.push("retried");
    const late = h.push("earlier");
    const warmUp = h.push(UNATTRIBUTED);
    expect(
      await h.attribution.discardAttempt("retried", "spec retried")
    ).toEqual([warmUp]);
    expect(h.received.get("earlier")!.map((r) => r.e)).toEqual([late]);
    const final = h.push("retried");
    expect(await h.attribution.takeWindow("retried", "spec retried")).toEqual([
      final,
    ]);
    expect(h.attribution.tally()).toMatchObject({
      captured: 4,
      current: 2,
      handedBack: 1,
      retryDiscarded: 1,
      ok: true,
    });
  });

  it("keeps a retried attempt's own entries that `keep` accepts", async () => {
    const h = harness(reprobe);
    h.own("retried");
    const firstVisit = h.push("retried");
    h.push("retried");
    expect(
      await h.attribution.discardAttempt(
        "retried",
        "spec retried",
        (e) => e === firstVisit
      )
    ).toEqual([firstVisit]);
    expect(h.attribution.tally()).toMatchObject({
      captured: 2,
      current: 1,
      retryDiscarded: 1,
      ok: true,
    });
  });

  it("drains each entry to its issuer, and an issuer-less one to the last owner", async () => {
    const h = harness(reprobe);
    h.own("digital-twin");
    h.own("crawl:/a");
    const fromSpec = h.push("digital-twin");
    const orphan = h.push(UNATTRIBUTED);
    expect(await h.attribution.drain("the end", { reprobe: true })).toBe(2);
    expect(h.received.get("digital-twin")!.map((r) => r.e)).toEqual([fromSpec]);
    expect(h.received.get("crawl:/a")!.map((r) => r.e)).toEqual([orphan]);
    expect(await h.attribution.drain("the end", { reprobe: true })).toBe(0);
    expect(h.attribution.tally().ok).toBe(true);
  });

  it("gives a re-sampled route's later entries to its latest visit", async () => {
    const h = harness(reprobe);
    h.own("crawl:/a");
    const first = h.received.get("crawl:/a")!;
    h.own("crawl:/a");
    h.push("crawl:/a");
    await h.attribution.drain("the end", { reprobe: true });
    expect(first).toEqual([]);
    expect(h.received.get("crawl:/a")).toHaveLength(1);
  });
});

describe("createSinkAttribution re-probe", () => {
  it("counts an entry the re-probe cleared, and judges only the rest", async () => {
    const cleared = new Set<Entry>();
    const h = harness(async (entries) =>
      entries.filter((e) => !cleared.has(e))
    );
    cleared.add(h.push("a"));
    const persistent = h.push("a");
    expect(await h.attribution.takeWindow("a", "spec a")).toEqual([persistent]);
    expect(h.attribution.tally()).toMatchObject({
      captured: 2,
      current: 1,
      reprobeDropped: 1,
      ok: true,
    });
  });

  it("puts an entry pushed while a re-probe is awaited in the next window only", async () => {
    let during: Entry | undefined;
    const h = harness(async (entries) => {
      during ??= h.push("a");
      return entries;
    });
    const first = h.push("a");
    expect(await h.attribution.takeWindow("a", "spec a")).toEqual([first]);
    h.own("a");
    expect(await h.attribution.takeWindow("b", "spec b")).toEqual([]);
    expect(h.received.get("a")!.map((r) => r.e)).toEqual([during]);
    expect(h.attribution.tally().ok).toBe(true);
  });

  it("keeps a drained entry without re-probing it when told not to", async () => {
    let probed = 0;
    const h = harness(async () => {
      probed++;
      return [];
    });
    h.own("a");
    const e = h.push("a");
    await h.attribution.drain("the browser close", { reprobe: false });
    expect(probed).toBe(0);
    expect(h.received.get("a")!.map((r) => r.e)).toEqual([e]);
  });
});

describe("attribution invariant", () => {
  it("fails when an entry was captured but never read", () => {
    const h = harness();
    h.push("a");
    expect(h.attribution.tally()).toMatchObject({ unaccounted: 1, ok: false });
  });

  it("fails when an entry's group reaches no owner", async () => {
    const h = harness();
    h.own("a");
    const e = h.push("a");
    // The owner registry misses the issuer the entry was grouped under.
    h.attribution.handBack(new Map([["missing", [e]]]), "spec b");
    expect(h.attribution.tally()).toMatchObject({ unaccounted: 1, ok: false });
  });

  it("fails when a finding is drained and no spec or route ever ran", async () => {
    const h = harness();
    h.push(UNATTRIBUTED);
    await h.attribution.drain("the end", { reprobe: true });
    expect(h.attribution.tally().ok).toBe(false);
  });

  it("fails when an entry is judged twice", async () => {
    const h = harness();
    h.own("a");
    const e = h.push("a");
    await h.attribution.drain("the end", { reprobe: true });
    h.attribution.handBack(new Map([["a", [e]]]), "again");
    expect(h.attribution.tally()).toMatchObject({ countedTwice: 1, ok: false });
  });

  it("says so in the log line", async () => {
    const h = harness();
    const ok = h.attribution.tally();
    expect(formatAttribution(ok, ok, 1)).toBe(
      "[spec-ci] attribution: server captured=0 handed_back=0 reprobe_dropped=0 " +
        "retry_discarded=0 drain_passes=1 console captured=0 handed_back=0 " +
        "retry_discarded=0 invariant=ok\n"
    );
    h.push("a");
    const bad = formatAttribution(ok, h.attribution.tally(), 1);
    expect(bad).toContain("invariant=VIOLATED");
    expect(bad).toContain("ATTRIBUTION-INVARIANT");
    expect(bad).toContain("console: 1 unaccounted");
  });
});

describe("runBoundedDrain", () => {
  /** A pass that takes the scripted counts and records whether it re-probed. */
  const scripted = (counts: number[]) => {
    const reprobes: boolean[] = [];
    const pass = async (opts: { reprobe: boolean }): Promise<number> => {
      reprobes.push(opts.reprobe);
      return counts[reprobes.length - 1] ?? 1;
    };
    return { reprobes, pass };
  };

  it("stops at the first empty pass", async () => {
    const { reprobes, pass } = scripted([2, 0]);
    expect(await runBoundedDrain(pass)).toBe(2);
    expect(reprobes).toEqual([true, true]);
  });

  it("stops re-probing a page that keeps producing entries", async () => {
    const { reprobes, pass } = scripted([]);
    expect(await runBoundedDrain(pass)).toBe(MAX_REPROBED_DRAIN_PASSES + 1);
    expect(reprobes).toEqual([true, true, true, false]);
  });
});

describe("finding verdict", () => {
  it.each([
    [{ waived: false, sessionLost: false }, true, "GATING"],
    [{ waived: false, sessionLost: true }, false, "not gating (session lost)"],
    [{ waived: true, sessionLost: false }, false, "waived"],
    [{ waived: true, sessionLost: true }, false, "waived"],
  ])("%o gates: %s, logged as %s", (finding, gates, word) => {
    expect(findingGates(finding)).toBe(gates);
    expect(findingVerdict(finding)).toBe(word);
  });

  it("agrees with the crawl rollup", () => {
    for (const sessionLost of [false, true]) {
      const rollup = routeFindings({
        sessionLost,
        healthFail: false,
        unwaivedConsoleErrors: [],
        unwaivedServerErrors: [{ status: 500, method: "GET" }],
      });
      expect(rollup.total > 0).toBe(
        findingGates({ waived: false, sessionLost })
      );
    }
  });

  it("names the owner and where the entry was delivered", () => {
    expect(
      formatHandBack({
        owner: "spec digital-twin",
        what: "5xx",
        during: "crawl /a",
        detail: "GET 500 http://localhost:3001/api/x",
        verdict: "GATING",
      })
    ).toBe(
      "[spec-ci] spec digital-twin late 5xx, delivered during crawl /a: " +
        "GET 500 http://localhost:3001/api/x GATING\n"
    );
  });
});
