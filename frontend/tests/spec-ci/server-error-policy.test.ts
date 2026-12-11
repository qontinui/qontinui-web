import { describe, expect, it } from "vitest";

import {
  type AttributionCtx,
  assignToIssuer,
  createRequestAttributor,
  groupTailByIssuer,
  isHarnessReprobe,
  REPROBE_HEADER,
  type ServerErrorEntry,
} from "./server-error-policy";

function entry(
  specId: string,
  url = "http://localhost:3001/api/x"
): ServerErrorEntry {
  return {
    specId,
    transitionId: "crawl",
    url,
    status: 502,
    method: "GET",
    ts: 0,
  };
}

describe("isHarnessReprobe", () => {
  it("recognises the header the gateway re-probe sets", () => {
    expect(isHarnessReprobe({ [REPROBE_HEADER]: "1", accept: "*/*" })).toBe(
      true
    );
  });

  it("does not treat an app request as a re-probe", () => {
    // An app GET of the same URL the re-probe hits (Spec CI run 48795118014's
    // /api/v1/agent-registry/admin/registry) carries no such header, so a
    // real 502 from it is still captured.
    expect(isHarnessReprobe({ accept: "application/json" })).toBe(false);
    expect(isHarnessReprobe({})).toBe(false);
  });

  it("matches Playwright's lower-cased header name", () => {
    expect(REPROBE_HEADER).toBe(REPROBE_HEADER.toLowerCase());
  });
});

describe("createRequestAttributor", () => {
  it("attributes a response to the context its request went out under", () => {
    const ctx: AttributionCtx = { specId: "crawl:/a", transitionId: "crawl" };
    const attributor = createRequestAttributor<object>(() => ctx);
    const request = {};
    attributor.noteRequest(request);
    // The harness moves on to the next route before the response arrives.
    ctx.specId = "crawl:/b";
    expect(attributor.ctxFor(request).specId).toBe("crawl:/a");
  });

  it("snapshots the context, so a later change does not reach a noted request", () => {
    const ctx: AttributionCtx = { specId: "crawl:/a", transitionId: "crawl" };
    const attributor = createRequestAttributor<object>(() => ctx);
    const request = {};
    attributor.noteRequest(request);
    ctx.transitionId = "t1";
    expect(attributor.ctxFor(request).transitionId).toBe("crawl");
  });

  it("falls back to the current context for a request it never saw", () => {
    const ctx: AttributionCtx = { specId: "crawl:/b", transitionId: "crawl" };
    const attributor = createRequestAttributor<object>(() => ctx);
    expect(attributor.ctxFor({}).specId).toBe("crawl:/b");
  });
});

describe("assignToIssuer", () => {
  const earlier = new Set(["crawl:/a", "crawl:/b"]);

  it("keeps the current route's own entries with it", () => {
    const own = entry("crawl:/c");
    const { current, late } = assignToIssuer([own], "crawl:/c", earlier);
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
      earlier
    );
    expect(current).toEqual([own]);
    expect(late.get("crawl:/a")).toEqual([fromA]);
    expect(late.get("crawl:/b")).toEqual([fromB]);
    // Every entry lands somewhere.
    expect(current.length + [...late.values()].flat().length).toBe(3);
  });

  it("keeps an entry with no crawl issuer on the current route, so it still gates", () => {
    const fromSpecLane = entry("spec:digital-twin");
    const unattributed = entry("(unattributed)");
    const { current, late } = assignToIssuer(
      [fromSpecLane, unattributed],
      "crawl:/c",
      earlier
    );
    expect(current).toEqual([fromSpecLane, unattributed]);
    expect(late.size).toBe(0);
  });

  it("treats every crawl issuer as earlier in the drain after the last route", () => {
    const fromB = entry("crawl:/b");
    const fromSpecLane = entry("spec:x");
    const { current, late } = assignToIssuer(
      [fromB, fromSpecLane],
      null,
      earlier
    );
    expect(late.get("crawl:/b")).toEqual([fromB]);
    expect(current).toEqual([fromSpecLane]);
  });
});

describe("groupTailByIssuer", () => {
  const crawled = new Set(["crawl:/a", "crawl:/b"]);

  it("hands a tail entry back to the crawl route that issued it", () => {
    const fromA = entry("crawl:/a");
    const groups = groupTailByIssuer([fromA], "crawl:/b", crawled);
    expect([...groups.keys()]).toEqual(["crawl:/a"]);
    expect(groups.get("crawl:/a")).toEqual([fromA]);
  });

  it("gives an entry with no crawl issuer to the last route, never dropping it", () => {
    const fromSpecLane = entry("spec:x");
    const unattributed = entry("(unattributed)");
    const groups = groupTailByIssuer(
      [fromSpecLane, unattributed],
      "crawl:/b",
      crawled
    );
    expect([...groups.keys()]).toEqual(["crawl:/b"]);
    expect(groups.get("crawl:/b")).toEqual([fromSpecLane, unattributed]);
  });

  it("merges the last route's own late entries with the no-issuer ones", () => {
    const fromB = entry("crawl:/b");
    const fromSpecLane = entry("spec:x");
    const fromA = entry("crawl:/a");
    const groups = groupTailByIssuer(
      [fromB, fromSpecLane, fromA],
      "crawl:/b",
      crawled
    );
    expect(groups.get("crawl:/a")).toEqual([fromA]);
    expect(groups.get("crawl:/b")).toEqual([fromB, fromSpecLane]);
    // Every entry lands in exactly one group.
    expect([...groups.values()].flat()).toHaveLength(3);
  });

  it("returns no groups when nothing arrived after the last route", () => {
    expect(groupTailByIssuer([], "crawl:/b", crawled).size).toBe(0);
  });
});
