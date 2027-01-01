/**
 * /admin/coord/home in presentation mode — plan
 * `2026-10-23-console-presentation-spaces` Phase 2. This file is the proof
 * `PRESENTATION_READY_ROUTES` names for the route (`presentationReadiness.ts`).
 *
 * It renders the REAL page through the presentation helper
 * (`renderInPresentationMode`: the real UI Bridge provider, a fixed presenting
 * lens, a ready redaction scope), mocking only its data sources — the
 * transport the project-state read goes through, and the tenant list — over
 * fixtures (`__fixtures__/presentationFixture.ts`) that feed every free-text
 * carrier the page can show, in every state its regions render. It asserts:
 *
 *  1. `expectPresentationSafe` in every state — read, blocks not read, no live
 *     initiative, decisions counted but not served, nothing read yet, a first
 *     read that failed — behind every disclosure: no enabled write control,
 *     no write or undeclared UI Bridge action, no cost, no identity, every
 *     caption; and no fixture identifier anywhere in the DOM, attributes
 *     included;
 *  2. each region in presentation mode: its caption, the provenance of its
 *     figures, and its carriers redacted (and a first-party one shown);
 *  3. Correct? shows no write control while presenting;
 *  4. a kept reading after a failed refresh is named as the last one, led by
 *     the failure, and dated by its read — never as current; a failure is
 *     explained in the page's own fixed words where its arm has some (the
 *     door not deployed, an answer that is no project state, the web proxy
 *     giving up on coord) and withheld otherwise, never in its own text;
 *  5. the refresh is a read, registered with the UI Bridge where it renders;
 *  6. the route is registered presentation-ready, so the console's page gate
 *     renders it rather than withholding it;
 *  7. the operator console unchanged: every carrier verbatim, the raw lines,
 *     the titles and the answer link, and no lens chrome;
 *  8. an open row stays the record that was opened when a poll removes the
 *     row above it, in both modes: a presented row's key is an alias of the
 *     operator's, never its position.
 *
 * The pure half (descriptors, repository attribution, allowlists) is pinned
 * in `_lib/homeLens.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { UNKNOWN_AMBER } from "@/components/console";
import {
  FixedPresentationMode,
  NAVIGATION_ONLY_ATTRIBUTE,
  PresentationPage,
  WITHHELD_PAGE_TITLE,
  isPresentationReady,
  sessionMachineAliases,
  type CaptionKey,
} from "@/components/presentation";
import {
  FAILURE_REASON_WITHHELD,
  FAILURE_SENTENCE_WITHHELD,
} from "@/components/operations/presentedFailure";
import {
  expectPresentationSafe,
  renderInPresentationMode,
  type PresentationRenderResult,
} from "@/test/presentation";
import {
  CLIENT_DOMAIN,
  FIRST_PARTY_HEADLINE,
  FIRST_PARTY_REPO,
  FIRST_PARTY_SHAPED_SERVICE,
  FOREIGN_REPO,
  FIRST_PARTY_UNIT_TITLE,
  GATE_ID,
  HIDDEN_UNIT_TITLE,
  HOST_BUILD,
  MUST_NOT_APPEAR,
  PROXY_TIMEOUT_REFUSAL_BODY,
  QUESTION_ID,
  REFRESH_FAILURE,
  ROUTE_UNAVAILABLE_BODY,
  SCOPE,
  SHARED_UNIT_TITLE,
  TENANT_ID,
  TENANT_NAME,
  UNLABELLED_FEED_SOURCE,
  completeWaitingListsBody,
  firstDecisionAnsweredBody,
  fullBody,
  initiativeBody,
  noLiveInitiativeBody,
  unitAlsoInUnknownGroupBody,
  unreadBlocksBody,
  unservedDecisionsBody,
} from "./__fixtures__/presentationFixture";
import {
  checkBehindEveryDisclosure,
  expandRow,
  openSourcesRead,
} from "./__fixtures__/homePageDriver";
import {
  COORD_TIMEOUT_TEXT,
  PROJECT_STATE_KEPT_SOURCE,
  PROJECT_STATE_SOURCE,
  UNLABELLED_SOURCE,
} from "./_lib/homeLens";
import {
  NOT_A_PROJECT_STATE_TEXT,
  PROJECT_STATE_ROUTE_UNAVAILABLE_TEXT,
} from "@/components/admin/coord/coordHomeStatus";
import { HOME_REFRESH_ACTION, HOME_REFRESH_ID } from "./_components/HomeLens";
import {
  resetSupplements,
  stalledSubprojects,
} from "./__fixtures__/supplementReads";

/**
 * The transport `fetchProjectState` reads through. Every answer is a FRESH
 * `Response`: a body can be read only once.
 */
const httpFetch = vi.fn();
// The page's reads beside the project state (machine roster, the queue
// counts) are answered calm by `supplementReads` unless a test says otherwise.
vi.mock("@/services/service-factory", async () => {
  const s = await import("./__fixtures__/supplementReads");
  return {
    httpClient: s.homeTransport(
      (...args: unknown[]) => httpFetch(...args) as Promise<Response>
    ),
  };
});

// The tenant list the strip names the tenant from — the fixture's tenant,
// whose name carries a client's.
vi.mock("@/contexts/tenant-context", async () => {
  const f = await import("./__fixtures__/presentationFixture");
  return {
    useTenant: () => ({
      tenants: [{ id: f.TENANT_ID, name: f.TENANT_NAME }],
      activeTenantId: f.TENANT_ID,
      loading: false,
      error: null,
    }),
  };
});

// The console's page gate (`PresentationPage`) reads the pathname.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => "/admin/coord/home",
}));

import CoordHomePage from "./page";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/**
 * Every caption the page renders in presentation mode over the fixtures.
 * Correct? is left out of the presented page while nothing measures it
 * (`fullBody`'s `verification_metrics_door_absent`), so its caption is
 * required only where a body gives it a reading (`WITH_CORRECT`).
 */
const HOME_CAPTIONS: CaptionKey[] = [
  "coordination-overview.page",
  "coordination-overview.strip",
  "coordination-overview.needs-you",
  "coordination-overview.degrading",
  "coordination-overview.on-track",
  "coordination-overview.does-not-know",
];
const WITH_CORRECT: CaptionKey[] = [
  ...HOME_CAPTIONS,
  "coordination-overview.correct",
];

/** Correct? with a reading the presented page shows: coord gave none. */
const CORRECT_UNREAD = {
  correctness: { state: "unknown", reason: "probe_token_withheld" },
};

/** The six regions, as their captions and testids name them. */
const REGIONS = [
  "strip",
  "needs-you",
  "degrading",
  "on-track",
  "correct",
  "does-not-know",
] as const;

/** The regions `fullBody` presents — Correct? is left out (nothing measures it). */
const PRESENTED = REGIONS.filter((r) => r !== "correct");

function resetEnvironment() {
  httpFetch.mockReset();
  resetSupplements();
  sessionMachineAliases.reset();
  window.localStorage.clear();
  window.sessionStorage.clear();
}

/** The page in presentation mode over `body`, once its read has landed. */
async function renderPresenting(
  body: unknown
): Promise<PresentationRenderResult> {
  httpFetch.mockImplementation(async () => jsonResponse(body));
  const view = renderInPresentationMode(<CoordHomePage />, { scope: SCOPE });
  await waitFor(() => expect(httpFetch).toHaveBeenCalled());
  await waitFor(() =>
    expect(screen.queryByTestId("coord-home.unread")).not.toBeInTheDocument()
  );
  return view;
}

/** The fixture's identifiers found anywhere in the DOM — text AND attributes. */
function leakedIdentifiers(): string[] {
  const html = document.body.innerHTML.toLowerCase();
  return MUST_NOT_APPEAR.filter((needle) =>
    html.includes(needle.toLowerCase())
  );
}

/** The provenance chips a region's caption carries. */
/** The page's one provenance line's chips (`PageProvenance`). */
function pageChips(): HTMLElement[] {
  const line = screen.queryByTestId("coord-home.provenance");
  return line
    ? [...line.querySelectorAll<HTMLElement>("[data-provenance]")]
    : [];
}

/**
 * A region's project-state chips. A region whose figures also come from a
 * read beside the project state (machine health, the queue counts —
 * `_lib/homeSupplements.ts`) carries a chip for each of those too; those are
 * pinned in `page.ux.presentation.test.tsx`.
 */
function regionChips(region: (typeof REGIONS)[number]): HTMLElement[] {
  const caption = document.querySelector<HTMLElement>(
    `[data-presentation-section="coordination-overview.${region}"]`
  );
  if (!caption) throw new Error(`region ${region} has no caption`);
  return [...caption.querySelectorAll<HTMLElement>("[data-provenance]")].filter(
    (chip) => /coord's project state/.test(chip.textContent ?? "")
  );
}

/**
 * Controls in `root` an evaluator could use to change something: enabled,
 * and neither navigation-only, a link, nor a pure disclosure.
 */
function writeControlsIn(root: Element): Element[] {
  return [
    ...root.querySelectorAll(
      'button, input, select, textarea, summary, a[href], [contenteditable], [role="button"], [role="switch"], [role="checkbox"], [role="combobox"], [role="menuitem"]'
    ),
  ].filter((el) => {
    if (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true")
      return false;
    if (el.hasAttribute(NAVIGATION_ONLY_ATTRIBUTE)) return false;
    if (el.matches("a[href]")) return false;
    const popup = el.getAttribute("aria-haspopup");
    const disclosure =
      el.hasAttribute("aria-expanded") &&
      (popup === null || popup === "false") &&
      el.tagName.toLowerCase() === "button";
    return !disclosure;
  });
}

/**
 * One repository group's entry in the no-recorded-change list under the
 * repository list — visible on first load, with no row opened (q7).
 */
function noChangeGroup(text: string): HTMLElement {
  const group = screen
    .getAllByTestId("coord-home.on-track.no-recorded-change.group")
    .find((g) => (g.firstElementChild?.textContent ?? "").includes(text));
  if (!group) throw new Error(`no no-recorded-change group for ${text}`);
  return group;
}

describe("/admin/coord/home?present=1 — safe to show an outsider", () => {
  beforeEach(resetEnvironment);

  it("never READS the operator-only stalled-subprojects count, let alone shows it", async () => {
    await renderPresenting(fullBody());
    // The page has settled (its project state landed); the line's read would
    // have gone out on mount with the others.
    await waitFor(() =>
      expect(screen.queryByTestId("coord-home.unread")).not.toBeInTheDocument()
    );
    expect(stalledSubprojects).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId("coord-home.stalled-subprojects")
    ).not.toBeInTheDocument();
  });

  it("over every carrier: no write control, no cost, no identity, every caption — behind every disclosure", async () => {
    const view = await renderPresenting(fullBody());

    // The carriers ARE on the page — so their identifiers' absence below is
    // redaction, not an empty render.
    expect(screen.getAllByTestId("coord-home.needs-you.row")).toHaveLength(3);
    expect(
      screen.getAllByTestId("coord-home.degrading.degrading")
    ).toHaveLength(6);
    expect(screen.getAllByTestId("coord-home.degrading.declared")).toHaveLength(
      1
    );
    expect(screen.getAllByTestId("coord-home.on-track.group")).toHaveLength(4);
    openSourcesRead();
    // One of the fixture's ten sources is not built yet: counted on one
    // line while presenting, not listed.
    const sourceRows = screen.getAllByTestId("coord-home.does-not-know.row");
    expect(sourceRows).toHaveLength(9);
    // A detection_bound row reads as the time for a fault on its area to
    // reach the view, never as a source with no name or a data age.
    const detection = sourceRows.find((r) =>
      r.textContent?.includes("Time for a fault on merge train")
    );
    expect(detection).toBeDefined();
    expect(detection).toHaveTextContent(
      "a fault can be up to 1h old before coord sees it"
    );
    expect(detection).not.toHaveTextContent(/may be up to/);
    // A plane coord derived no bound for says so, named by its area.
    const underivable = sourceRows.find((r) =>
      r.textContent?.includes("Time for a fault on cloud service")
    );
    expect(underivable).toBeDefined();
    expect(underivable).toHaveTextContent("no detection bound known");
    expect(underivable).not.toHaveTextContent(/no name for|not stated/);
    expect(
      screen.getByTestId("coord-home.does-not-know.not-built")
    ).toHaveTextContent(
      "1 further source is not built yet, so this view does not show it."
    );
    expect(
      document.querySelectorAll('[data-redacted="true"]').length
    ).toBeGreaterThanOrEqual(8);
    // ...and what the scope clears still shows: the first-party repository's
    // merge-train headline and name.
    expect(screen.getByText(FIRST_PARTY_HEADLINE)).toBeInTheDocument();
    expect(screen.getByTestId("coord-home.degrading")).toHaveTextContent(
      FIRST_PARTY_REPO
    );

    checkBehindEveryDisclosure(() => {
      expectPresentationSafe(view, {
        captions: HOME_CAPTIONS,
        forbidden: MUST_NOT_APPEAR,
      });
      expect(leakedIdentifiers(), "identifiers in the DOM").toEqual([]);
    });
    // Under the first-party repository, with no disclosure opened: its own
    // unit is named; the shared one and the one a cut-short foreign list may
    // hide are not.
    const own = noChangeGroup(FIRST_PARTY_REPO);
    expect(own).toHaveTextContent(FIRST_PARTY_UNIT_TITLE);
    expect(document.body.textContent).not.toContain(SHARED_UNIT_TITLE);
    expect(document.body.textContent).not.toContain(HIDDEN_UNIT_TITLE);
    expectPresentationSafe(view, {
      captions: HOME_CAPTIONS,
      forbidden: MUST_NOT_APPEAR,
    });
  });

  it("when coord could not read its blocks: each says so, and coord's error chain is never quoted", async () => {
    const view = await renderPresenting(unreadBlocksBody());
    // The page never quotes the needs block's error, in either mode.
    const needs = screen.getByTestId("coord-home.needs-you.not-read");
    expect(needs).toHaveTextContent(/could not read/);
    expect(needs.textContent).not.toMatch(/acme|error/i);
    for (const block of ["degrading", "on-track"]) {
      const notRead = screen.getByTestId(`coord-home.${block}.not-read`);
      expect(notRead).toHaveTextContent(/could not read/);
      expect(
        within(notRead).getByTestId(
          `coord-home.${block}.not-read.error-withheld`
        )
      ).toHaveTextContent(
        `Coord reported an error. ${FAILURE_SENTENCE_WITHHELD}`
      );
      // The operator's disclosure quoting the chain is not rendered at all.
      expect(
        within(notRead).queryByTestId(`coord-home.${block}.not-read.error`)
      ).toBeNull();
    }
    // The initiative's parse error is a fixed sentence, never coord's.
    const initiative = screen.getByTestId("coord-home.on-track.initiative");
    expect(initiative).toHaveTextContent(
      "The current initiative's document could not be read as written, so its status and scope are not shown."
    );
    expect(initiative).not.toHaveTextContent(/could not be parsed|Reason · /);
    checkBehindEveryDisclosure(() => {
      expectPresentationSafe(view, {
        captions: WITH_CORRECT,
        forbidden: MUST_NOT_APPEAR,
      });
      expect(leakedIdentifiers()).toEqual([]);
    });
  });

  it("when no initiative is live: coord's reason is a descriptor", async () => {
    const view = await renderPresenting(noLiveInitiativeBody());
    const initiative = screen.getByTestId("coord-home.on-track.initiative");
    expect(initiative).toHaveTextContent(
      /No live initiative — Reason · no live initiative · /
    );
    expectPresentationSafe(view, {
      captions: HOME_CAPTIONS,
      forbidden: MUST_NOT_APPEAR,
    });
    expect(leakedIdentifiers()).toEqual([]);
  });

  it("when coord counted decisions but served none: it says so, with no instruction to open a page it cannot show", async () => {
    const view = await renderPresenting(unservedDecisionsBody());
    const unserved = screen.getByTestId("coord-home.needs-you.unserved");
    // The Questions page is not presentation-ready, so "open Questions"
    // would be a dead end: the sentence ends instead.
    expect(unserved).toHaveTextContent(
      /^Coord counted 2 decisions for you but served none of them\.$/
    );
    expect(within(unserved).queryByRole("link")).toBeNull();
    expect(unserved.querySelector("[data-lens-link]")).toBeNull();
    expectPresentationSafe(view, {
      captions: HOME_CAPTIONS,
      forbidden: MUST_NOT_APPEAR,
    });
  });

  it("when needs_me is not built yet: the counts stand in for it, with no 'not built' line and no pointer at pages it cannot show", async () => {
    const view = await renderPresenting(
      fullBody({ needs_me: { state: "not_implemented", total: 0, items: [] } })
    );
    const region = screen.getByTestId("coord-home.needs-you");
    expect(
      screen.queryByTestId("coord-home.needs-you.not-read")
    ).not.toBeInTheDocument();
    expect(region).not.toHaveTextContent(/not built|does not serve/);
    expect(
      screen.getByTestId("coord-home.needs-you.count")
    ).toBeEmptyDOMElement();
    expect(
      within(region).getByTestId("coord-home.needs-you.counts")
    ).toHaveTextContent("Approvals waiting on the operator: 0");
    expect(region.textContent).not.toMatch(/Pending decisions|Questions|Gates/);
    expect(within(region).queryByRole("link")).toBeNull();
    expectPresentationSafe(view, {
      captions: HOME_CAPTIONS,
      forbidden: MUST_NOT_APPEAR,
    });
  });

  it.each(["could_not_read", "stale", "unknown"])(
    "when needs_me is %s: it says it is not known, with no pointer at pages it cannot show",
    async (state) => {
      const view = await renderPresenting(
        fullBody({ needs_me: { state, total: 0, items: [] } })
      );
      const notRead = screen.getByTestId("coord-home.needs-you.not-read");
      expect(notRead).toHaveAttribute("data-block-state", state);
      expect(notRead.textContent).not.toBe("");
      // Neither Questions nor Gates is presentation-ready, so naming them
      // would send an evaluator to two pages that open nothing: the counts
      // read from their lists name what is counted instead.
      expect(notRead.textContent).not.toMatch(
        /Pending decisions|Questions|Gates/
      );
      expect(
        within(notRead).getByTestId("coord-home.needs-you.counts")
      ).toHaveTextContent("Approvals waiting on the operator: 0");
      expect(within(notRead).queryByRole("link")).toBeNull();
      expect(notRead.querySelector("[data-lens-link]")).toBeNull();
      expectPresentationSafe(view, {
        captions: HOME_CAPTIONS,
        forbidden: MUST_NOT_APPEAR,
      });
    }
  );

  it("before any read lands: every region is UNKNOWN, dated UNKNOWN", async () => {
    httpFetch.mockReturnValue(new Promise(() => {}));
    const view = renderInPresentationMode(<CoordHomePage />, { scope: SCOPE });
    await waitFor(() => expect(httpFetch).toHaveBeenCalled());
    // The page's one provenance line dates the project state UNKNOWN; no
    // region repeats it.
    const chips = pageChips();
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveTextContent(`source: ${PROJECT_STATE_SOURCE}`);
    expect(chips[0]).toHaveAttribute("data-provenance-known", "false");
    expect(chips[0]).toHaveTextContent("as of UNKNOWN");
    expect(chips[0]).toHaveClass(...UNKNOWN_AMBER.split(" "));
    for (const region of REGIONS) {
      expect(regionChips(region), region).toHaveLength(0);
    }
    expectPresentationSafe(view, { captions: WITH_CORRECT });
  });

  it("when the first read meets a deployment without the door: the page's own sentence says why, never the failure's text", async () => {
    httpFetch.mockImplementation(
      async () => new Response(ROUTE_UNAVAILABLE_BODY, { status: 404 })
    );
    const view = renderInPresentationMode(<CoordHomePage />, { scope: SCOPE });
    // "Unknown — and here is why": a reason the page states in its own fixed
    // words is not withheld (`presentableProjectStateFailure`).
    await waitFor(() =>
      expect(screen.getByTestId("coord-home.unread")).toHaveTextContent(
        `Coord's project state could not be read: ${PROJECT_STATE_ROUTE_UNAVAILABLE_TEXT}. Every count on this page is a dash, not a zero.`
      )
    );
    expect(document.body.textContent).not.toMatch(/globex|Not Found/i);
    expect(document.body.textContent).not.toContain(FAILURE_REASON_WITHHELD);
    expectPresentationSafe(view, {
      captions: HOME_CAPTIONS,
      forbidden: MUST_NOT_APPEAR,
    });
    expect(leakedIdentifiers()).toEqual([]);
  });

  it("when coord answers with something that is not a project state: the page's own sentence says so", async () => {
    httpFetch.mockImplementation(async () => jsonResponse(["globex"]));
    const view = renderInPresentationMode(<CoordHomePage />, { scope: SCOPE });
    await waitFor(() =>
      expect(screen.getByTestId("coord-home.unread")).toHaveTextContent(
        `could not be read: ${NOT_A_PROJECT_STATE_TEXT}.`
      )
    );
    expectPresentationSafe(view, {
      captions: HOME_CAPTIONS,
      forbidden: MUST_NOT_APPEAR,
    });
  });

  it("when the first read fails: it says so in fixed words, never in the failure's own text", async () => {
    httpFetch.mockRejectedValue(new Error(REFRESH_FAILURE));
    const view = renderInPresentationMode(<CoordHomePage />, { scope: SCOPE });
    await waitFor(() =>
      expect(screen.getByTestId("coord-home.unread")).toHaveTextContent(
        `could not be read: ${FAILURE_REASON_WITHHELD}.`
      )
    );
    expect(document.body.textContent).not.toMatch(/globex|coord\.globex/i);
    expectPresentationSafe(view, {
      captions: HOME_CAPTIONS,
      forbidden: MUST_NOT_APPEAR,
    });
    expect(leakedIdentifiers()).toEqual([]);
  });
});

describe("/admin/coord/home?present=1 — each region: caption, provenance, redaction", () => {
  beforeEach(resetEnvironment);

  it("captions every region in one sentence, and dates the project state once, by coord's answer", async () => {
    const body = fullBody();
    const view = await renderPresenting(body);
    for (const region of PRESENTED) {
      const caption = document.querySelector<HTMLElement>(
        `[data-presentation-section="coordination-overview.${region}"]`
      )!;
      // Title and ONE sentence — before the region's data; the why-it-
      // matters line is the page caption's alone.
      expect(
        caption.querySelector('[data-caption-part="one-liner"]'),
        region
      ).not.toBeNull();
      expect(
        caption.querySelector('[data-caption-part="why-it-matters"]'),
        region
      ).toBeNull();
      // No region repeats the project state's chip.
      expect(regionChips(region), region).toHaveLength(0);
    }
    const chips = pageChips();
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveTextContent(`source: ${PROJECT_STATE_SOURCE}`);
    expect(chips[0]).toHaveAttribute("data-provenance-known", "true");
    expect(chips[0]).toHaveTextContent(/as of (under a minute|\d+m) ago/);
    // Dated by coord's answer, which the chip's title states.
    expect(chips[0].getAttribute("title")).toMatch(
      /^Source: coord's project state\. As of /
    );
    // The caption leads its region: the strip's comes before the strip, the
    // others open their section.
    const stripCaption = screen.getByTestId("coord-home.strip.caption");
    expect(
      stripCaption.compareDocumentPosition(
        screen.getByTestId("coord-home.strip")
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    for (const region of PRESENTED.slice(1)) {
      const section = screen.getByTestId(`coord-home.${region}`);
      expect(section.firstElementChild).toBe(
        screen.getByTestId(`coord-home.${region}.caption`)
      );
    }
    expectPresentationSafe(view, { captions: HOME_CAPTIONS });
  });

  it("strip: the tenant's name is withheld and its id is not even a title", async () => {
    const view = await renderPresenting(fullBody());
    const tenant = screen.getByTestId("coord-home.strip.tenant");
    expect(tenant).not.toHaveAttribute("title");
    // Its kind alone: a tenant has no area, status or age on this page.
    expect(tenant).toHaveTextContent(/^Tenant: Project$/);
    expect(tenant.querySelector('[data-redacted="true"]')).not.toBeNull();
    expect(tenant.textContent).not.toContain(TENANT_NAME);
    expectPresentationSafe(view, { forbidden: [TENANT_NAME, TENANT_ID] });
  });

  it("needs you: every text of a decision is its descriptor, its ids are gone, and answering it is not offered", async () => {
    const view = await renderPresenting(fullBody());
    const region = screen.getByTestId("coord-home.needs-you");
    // The decision kinds: coord's own bucket in the table's words; the two
    // kinds parsed out of question text — one naming a client, one naming no
    // one — folded into fixed words with their summed count.
    expect(
      screen.getByTestId("coord-home.needs-you.by-domain")
    ).toHaveTextContent(
      /^By kind of decision: operator approval gate 1 · kinds not named here 2$/
    );
    const [question, gate] = screen.getAllByTestId("coord-home.needs-you.row");
    expect(question).toHaveTextContent(/Question · area unknown · decide · /);
    expect(gate).toHaveTextContent(/Approval · area unknown · approval · /);
    // The collapsed reason, and its title, are the recommendation's descriptor.
    const reason = within(question!).getByTestId("row-reason");
    expect(reason.textContent).toMatch(/^Recommendation · /);
    // So the caption promises only what that row shows: that one was given,
    // not what it says.
    const caption = screen.getByTestId("coord-home.needs-you.caption");
    expect(caption).toHaveTextContent(
      /and how many there are; what they say stays with the operator/i
    );
    expect(caption.textContent).not.toMatch(
      /shown with the agents' recommendation|carries it|settled in one read/
    );
    expect(reason.getAttribute("title")).toMatch(/^Recommendation · /);
    const detail = expandRow(region, /Question · /);
    expect(detail).toHaveTextContent(/Recommended: Recommendation · /);
    expect(detail).toHaveTextContent(/If you overturn it: Consequence · /);
    expect(detail).toHaveTextContent(/Options: Options · /);
    // The blocked unit is a descriptor, and not a link (its URL is its slug);
    // a phase that is not a number is withheld.
    // The unit's own fact — it is blocked — not the question's status or
    // age, which are another referent's.
    expect(detail).toHaveTextContent(
      /Blocks: Work unit · area unknown · blocked · age unknown, phase withheld/
    );
    expect(within(detail).queryByRole("link")).toBeNull();
    expect(detail.querySelector("[data-lens-link]")).toBeNull();
    // Answering is the operator's: no link, no sentence about it.
    expect(screen.queryByTestId("coord-home.needs-you.answer")).toBeNull();
    expect(region.textContent).not.toMatch(/Answer it|served no page/);
    // R8's raw line (the question's id) is not rendered.
    expect(detail.querySelector("[data-console-raw]")).toBeNull();
    // A numeric phase reads as itself.
    expect(expandRow(region, /Approval · /)).toHaveTextContent(
      /Blocks: a piece of work, phase 3/
    );
    expectPresentationSafe(view, {
      forbidden: [QUESTION_ID, GATE_ID, "acme", "globex"],
    });
  });

  it("degrading: machines are aliases, a foreign headline is withheld, the first-party one shows", async () => {
    const view = await renderPresenting(fullBody());
    const region = screen.getByTestId("coord-home.degrading");
    const rows = within(region).getAllByTestId(
      "coord-home.degrading.degrading"
    );
    // The machine's row: its headline withheld, its subject an alias.
    const machine = rows.find((r) => /runner/.test(r.textContent ?? ""))!;
    expect(machine).toHaveTextContent(/Degradation · runner · degrading · /);
    expect(within(machine).getByTestId("row-reason")).toHaveTextContent(
      /^Machine A · agent response bound$/
    );
    // The drained machine is another letter, on its declared row.
    expect(
      within(screen.getByTestId("coord-home.degrading.declared")).getByTestId(
        "row-reason"
      )
    ).toHaveTextContent(/^Machine B$/);
    // A foreign repository's row: headline and subject both withheld.
    const foreign = rows.find((r) =>
      /Repository · /.test(r.textContent ?? "")
    )!;
    expect(foreign).toHaveTextContent(/Degradation · merge train · degrading/);
    // The first-party repository's row shows both.
    const own = rows.find((r) =>
      (r.textContent ?? "").includes(FIRST_PARTY_REPO)
    )!;
    expect(own).toHaveTextContent(FIRST_PARTY_HEADLINE);
    // A cloud resource and an alert key: descriptors.
    expect(region).toHaveTextContent(/Service · cloud service · degrading/);
    expect(region).toHaveTextContent(/Alert · credential · degrading/);
    // Both services — one of them NAMED like a first-party repository — are
    // services, not repositories: only coord's `repo` subject binds a
    // repository, so neither the headline nor the subject shows.
    const services = rows.filter((r) =>
      /^cloud serviceDegradation · cloud service · degrading/.test(
        r.textContent ?? ""
      )
    );
    expect(services).toHaveLength(2);
    for (const service of services) {
      expect(within(service).getByTestId("row-reason")).toHaveTextContent(
        /^Service · cloud service · degrading · /
      );
    }
    expect(region.textContent).not.toContain(FIRST_PARTY_SHAPED_SERVICE);
    // The gap sentence keeps its words and drops coord's reason (the title).
    const gap = screen.getByTestId("coord-home.degrading.incomplete");
    expect(gap).toHaveTextContent(/Incomplete view — /);
    expect(gap).not.toHaveAttribute("title");
    // Watcher names are not even a title.
    for (const li of screen
      .getByTestId("coord-home.degrading.planes")
      .querySelectorAll("li")) {
      expect(li).not.toHaveAttribute("title");
    }
    // The detail: no raw line, and the drill keeps the presentation.
    const detail = expandRow(region, /Degradation · runner · degrading/);
    expect(detail.querySelector("[data-console-raw]")).toBeNull();
    expect(
      within(detail).getByRole("link", { name: /Open devops/ })
    ).toHaveAttribute("href", "/admin/coord/devops?present=1");
    // A drill to a page the presentation cannot show is left out, never
    // link-shaped text that opens nothing: the merge train's pipeline, the
    // credential's gates.
    for (const area of ["merge train", "credential"]) {
      const opened = expandRow(
        region,
        new RegExp(`Degradation · ${area} · degrading`)
      );
      expect(opened, area).toHaveTextContent(/Onset is when coord/);
      expect(opened.textContent, area).not.toMatch(/↗|Open (pipeline|gates)/);
      expect(opened.querySelector("[data-lens-link]"), area).toBeNull();
    }
    expectPresentationSafe(view, {
      forbidden: [HOST_BUILD, FIRST_PARTY_SHAPED_SERVICE, "acme", "globex"],
    });
  });

  it("on track: a repository and a unit show only when the scope clears every repository they belong to", async () => {
    const view = await renderPresenting(fullBody());
    const region = screen.getByTestId("coord-home.on-track");
    const groups = within(region).getAllByTestId("coord-home.on-track.group");
    const identities = groups.map(
      (g) => g.querySelector("[data-console-row] > span")?.textContent ?? ""
    );
    // The first-party repository is named; the foreign one and the bare one
    // (no owner to vouch for) are descriptors.
    expect(identities).toContain(FIRST_PARTY_REPO);
    // ...each its own stable alias, short enough for the chip, so the two
    // withheld repositories never read as one.
    expect(identities.filter((i) => /^Repository [A-Z]$/.test(i))).toEqual([
      "Repository A",
      "Repository B",
    ]);
    expect(identities).toContain("no repo named");
    // Its detail names it; the foreign group's says "this repository".
    const own = expandRow(region, FIRST_PARTY_REPO);
    expect(own).toHaveTextContent(`Work units that name ${FIRST_PARTY_REPO}.`);
    // Its no-recorded-change units are named under the list, visible without
    // the disclosure (q7); its waiting ones stay in the detail.
    const ownNoChange = noChangeGroup(FIRST_PARTY_REPO);
    expect(ownNoChange).toHaveTextContent(FIRST_PARTY_UNIT_TITLE);
    // A shared unit, and one a cut-short foreign list may hide: withheld, and
    // not linked.
    for (const el of [own, ownNoChange]) {
      expect(el).not.toHaveTextContent(SHARED_UNIT_TITLE);
      expect(el).not.toHaveTextContent(HIDDEN_UNIT_TITLE);
    }
    expect(own).toHaveTextContent(/Work unit · area unknown · waiting · /);
    expect(within(own).queryByRole("link")).toBeNull();
    // A withheld unit is never handed to a link at all — its URL carries the
    // slug its descriptor withholds — while the unit the scope clears is
    // (plain text today: its page is not presentation-ready yet).
    const unitNames = (redacted: "true" | "false") =>
      [own, ownNoChange].flatMap((el) => [
        ...el.querySelectorAll(
          `[data-testid^="coord-home.on-track.named."] [data-redacted="${redacted}"]`
        ),
      ]);
    expect(unitNames("true").length).toBeGreaterThanOrEqual(2);
    for (const name of unitNames("true")) {
      expect(name.closest("a, [data-lens-link]")).toBeNull();
    }
    expect(unitNames("false").map((n) => n.textContent)).toEqual([
      FIRST_PARTY_UNIT_TITLE,
    ]);
    expect(unitNames("false")[0]!.closest("[data-lens-link]")).not.toBeNull();
    const foreign = expandRow(region, /^Repository A/);
    expect(foreign).toHaveTextContent("Work units that name Repository A.");
    // The initiative: items and keys are descriptors, the end date (not a
    // date) is withheld, the start date (an ISO date) shows.
    const initiative = screen.getByTestId("coord-home.on-track.initiative");
    expect(initiative).toHaveTextContent(
      /Status live · from 2026-10-01 · ends withheld/
    );
    expect(
      within(initiative).getByTestId("coord-home.on-track.initiative.in-scope")
    ).toHaveTextContent(/Initiative item · in scope/);
    expect(
      screen.getByTestId("coord-home.on-track.initiative.unknown-key")
    ).toHaveTextContent(/\(Item keys · not listed\)/);
    expectPresentationSafe(view, { forbidden: MUST_NOT_APPEAR });
  });

  it("on track: an initiative status a person typed is worded live or not, never quoted", async () => {
    const body = fullBody();
    const view = await renderPresenting({
      ...body,
      on_track: {
        ...body.on_track,
        initiative: {
          ...body.on_track.initiative,
          status: "paused for the Globex audit",
          alignment: "unknown",
          reason: "no_declared_link",
        },
      },
    });
    expect(
      screen.getByTestId("coord-home.on-track.initiative")
    ).toHaveTextContent(/^Current initiativeStatus not live · from 2026-10-01/);
    expectPresentationSafe(view, { forbidden: MUST_NOT_APPEAR });
    expect(leakedIdentifiers()).toEqual([]);
  });

  it("on track: a start date a person typed is withheld unless it is a date", async () => {
    const view = await renderPresenting(
      initiativeBody({ starts: "when Acme Corp signs" })
    );
    expect(
      screen.getByTestId("coord-home.on-track.initiative")
    ).toHaveTextContent(/Status live · from withheld · ends withheld/);
    expectPresentationSafe(view, { forbidden: MUST_NOT_APPEAR });
    expect(leakedIdentifiers()).toEqual([]);
  });

  it.each([
    ["null", { ends: null }],
    ["absent", { ends: undefined }],
  ])(
    "on track: an initiative end date that is %s reads unknown, not withheld",
    async (_spelling, fields) => {
      const view = await renderPresenting(initiativeBody(fields));
      expect(
        screen.getByTestId("coord-home.on-track.initiative")
      ).toHaveTextContent(/Status live · from 2026-10-01 · ends unknown ·/);
      expectPresentationSafe(view, { forbidden: MUST_NOT_APPEAR });
      expect(leakedIdentifiers()).toEqual([]);
    }
  );

  it.each([
    ["null", { starts: null }],
    ["absent", { starts: undefined }],
  ])(
    "on track: an initiative start date that is %s reads unknown, not nothing",
    async (_spelling, fields) => {
      const view = await renderPresenting(initiativeBody(fields));
      expect(
        screen.getByTestId("coord-home.on-track.initiative")
      ).toHaveTextContent(/Status live · from unknown · ends withheld ·/);
      expectPresentationSafe(view, { forbidden: MUST_NOT_APPEAR });
      expect(leakedIdentifiers()).toEqual([]);
    }
  );

  it("on track: a unit also named by a group of an unknown kind is withheld, though the scope clears the repository that names it", async () => {
    const view = await renderPresenting(unitAlsoInUnknownGroupBody());
    const own = noChangeGroup(FIRST_PARTY_REPO);
    expect(own).toHaveTextContent(/Work unit · area unknown · no recorded/);
    expect(
      own.querySelector(
        '[data-testid^="coord-home.on-track.named."] [data-redacted="false"]'
      )
    ).toBeNull();
    // The group that names it: a kind this page does not recognise, so its row
    // says neither its key nor "repo", closed or open.
    const unknownGroup = screen
      .getAllByTestId("coord-home.on-track.group")
      .at(-1)!;
    expect(unknownGroup.querySelector("[data-console-row]")).toHaveTextContent(
      /^no repo named/
    );
    fireEvent.click(unknownGroup.querySelector("[data-console-row]")!);
    expect(unknownGroup).toHaveTextContent(
      "Work units that name this repository."
    );
    checkBehindEveryDisclosure(() => {
      expectPresentationSafe(view, {
        forbidden: [...MUST_NOT_APPEAR, FIRST_PARTY_UNIT_TITLE],
      });
      expect(document.body.textContent).not.toContain(FIRST_PARTY_UNIT_TITLE);
    });
  });

  it("on track: a waiting unit is named once no waiting list can hide it", async () => {
    const view = await renderPresenting(completeWaitingListsBody());
    const own = expandRow(
      screen.getByTestId("coord-home.on-track"),
      FIRST_PARTY_REPO
    );
    const waiting = within(own).getByTestId(
      "coord-home.on-track.named.waiting_on_condition"
    );
    const name = waiting.querySelector('[data-redacted="false"]');
    expect(name).toHaveTextContent(HIDDEN_UNIT_TITLE);
    expect(name!.closest("[data-lens-link]")).not.toBeNull();
    // The list it is cleared from, and only that one: the foreign repository's
    // own waiting unit stays withheld.
    expectPresentationSafe(view, {
      forbidden: MUST_NOT_APPEAR.filter((n) => n !== HIDDEN_UNIT_TITLE),
    });
  });

  it("correct: the row and its why; coord's reason token is not rendered", async () => {
    const view = await renderPresenting(fullBody(CORRECT_UNREAD));
    const region = screen.getByTestId("coord-home.correct");
    expect(region).toHaveTextContent(
      /Not known — coord gave no reading of trust calibration/
    );
    const detail = expandRow(region, /Not known/);
    expect(detail).toHaveTextContent(/survives independent checking/);
    expect(detail.querySelector("[data-console-raw]")).toBeNull();
    expectPresentationSafe(view, {
      captions: WITH_CORRECT,
      forbidden: ["probe_token_withheld"],
    });
  });

  it("correct: left out of the presented page while nothing measures it", async () => {
    const view = await renderPresenting(fullBody());
    expect(screen.queryByTestId("coord-home.correct")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(
      /trust-calibration|trust calibration/
    );
    expectPresentationSafe(view, { captions: HOME_CAPTIONS });
  });

  it("does not know: sources in words with no raw id, and coord's reasons as descriptors", async () => {
    const view = await renderPresenting(fullBody());
    const region = screen.getByTestId("coord-home.does-not-know");
    openSourcesRead();
    for (const label of region.querySelectorAll(
      "[data-console-row] span[title]"
    )) {
      // Only RowTime's time and the reason line carry a title; never a raw id.
      expect(label.getAttribute("title")).not.toMatch(
        /work_units|watcher:|fleet_health/
      );
    }
    expect(region).toHaveTextContent("Watcher feeding runner");
    // A source the page's table does not label reads in fixed words, not as
    // coord's identifier; its row, state and figures are kept.
    expect(within(region).getAllByText(UNLABELLED_SOURCE)).toHaveLength(2);
    expect(region.textContent).not.toMatch(
      /coord\.alerts|resource headroom|example.feed|example.lane/i
    );
    // A source the table does label keeps its words while presenting.
    expect(region).toHaveTextContent(
      "Which infrastructure alerts the operator can be shown"
    );
    expect(region).toHaveTextContent("Spare capacity on live machines");
    const detail = expandRow(region, "Work units");
    expect(detail).toHaveTextContent(/Why excluded: Reason · excluded · /);
    expect(detail.querySelector("[data-console-raw]")).toBeNull();
    // A source coord reported an error for says so — and that it is withheld,
    // not that it is quoted on a line that is not there.
    const failed = expandRow(region, "Machines in the fleet");
    expect(failed).toHaveTextContent(
      `Coord reported an error. ${FAILURE_SENTENCE_WITHHELD}`
    );
    expect(failed).not.toHaveTextContent(/quoted on the last line/);
    expectPresentationSafe(view, { forbidden: MUST_NOT_APPEAR });
  });

  it("does not know: a detection-bound row's withheld reason is a detection lag, never an exclusion", async () => {
    const view = await renderPresenting(fullBody());
    const region = screen.getByTestId("coord-home.does-not-know");
    for (const area of ["merge train", "cloud service"]) {
      const detail = expandRow(region, `Time for a fault on ${area}`);
      expect(detail).toHaveTextContent(
        /Why this lag: Reason · detection lag · /
      );
      expect(detail).not.toHaveTextContent(/excluded/i);
      expect(detail.querySelector("[data-console-raw]")).toBeNull();
    }
    expectPresentationSafe(view, { forbidden: MUST_NOT_APPEAR });
  });
});

describe("/admin/coord/home?present=1 — Correct? shows no write control", () => {
  beforeEach(resetEnvironment);

  it("offers only the disclosure of its own reading, registers no write action, and keeps its raw line off", async () => {
    const view = await renderPresenting(fullBody(CORRECT_UNREAD));
    const region = screen.getByTestId("coord-home.correct");
    expandRow(region, /Not known/);
    // The only control in the region is the row's own disclosure.
    const controls = region.querySelectorAll(
      "button, a[href], input, select, textarea"
    );
    expect(controls).toHaveLength(1);
    expect(controls[0]).toHaveAttribute("aria-expanded", "true");
    expect(writeControlsIn(region)).toEqual([]);
    // Nothing the region renders registers a write or destructive action.
    if (!("registry" in view.uiBridge)) throw new Error("registry not read");
    const inRegion = view.uiBridge.registry
      .getAllElements()
      .filter((e) => e.element && region.contains(e.element));
    for (const e of inRegion) {
      for (const action of Object.values(e.customActions ?? {})) {
        expect(action.effect, `${e.id}.${action.id}`).toBe("read");
      }
    }
    expect(region.querySelector("[data-console-raw]")).toBeNull();
    expectPresentationSafe(view, { captions: HOME_CAPTIONS });
  });
});

describe("/admin/coord/home?present=1 — a kept reading after a failed refresh", () => {
  beforeEach(resetEnvironment);

  async function failRefresh() {
    httpFetch.mockRejectedValueOnce(new Error(REFRESH_FAILURE));
    await act(async () => {
      fireEvent.click(screen.getByTestId(HOME_REFRESH_ID));
    });
    await waitFor(() =>
      expect(screen.getByTestId("coord-home.strip")).toHaveAttribute(
        "data-stale",
        "true"
      )
    );
  }

  it("leads with the failure in fixed words, names the reading as the last one, and dates it by its read", async () => {
    const body = fullBody();
    const view = await renderPresenting(body);
    expect(screen.queryByTestId("coord-home.kept-reading")).toBeNull();
    await failRefresh();

    // The failure leads, before the strip and every region.
    const notice = screen.getByTestId("coord-home.kept-reading");
    expect(notice).toHaveTextContent(
      `The latest read of coord's project state failed (${FAILURE_REASON_WITHHELD}). Everything below that comes from it is its last reading, not a current one. Machine health is a current read, with its own source.`
    );
    expect(
      notice.compareDocumentPosition(screen.getByTestId("coord-home.strip")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // Dated by its read: the notice's chip names the last read, and its time
    // is the answer's, known — never now. The page's own provenance line
    // yields to it, and no region repeats it.
    const chips = [
      ...notice.querySelectorAll<HTMLElement>("[data-provenance]"),
      ...PRESENTED.flatMap(regionChips),
    ];
    expect(chips).toHaveLength(1);
    expect(pageChips()).toHaveLength(0);
    for (const chip of chips) {
      expect(chip).toHaveTextContent(`source: ${PROJECT_STATE_KEPT_SOURCE}`);
      expect(chip).toHaveAttribute("data-provenance-known", "true");
      expect(chip).toHaveTextContent(/as of \d+m ago/);
      expect(chip.textContent).not.toMatch(/under a minute/);
    }
    // Never headed live: the strip says the reading is the last good one, and
    // its failure is the fixed words too.
    const strip = screen.getByTestId("coord-home.strip");
    expect(strip).toHaveTextContent(/at the last good read/);
    expect(strip).toHaveTextContent(
      `Last failure: ${FAILURE_REASON_WITHHELD}.`
    );
    expect(document.body.textContent).not.toContain("coord.globex.internal");
    expectPresentationSafe(view, {
      captions: HOME_CAPTIONS,
      forbidden: MUST_NOT_APPEAR,
    });
    expect(leakedIdentifiers()).toEqual([]);
  });

  it("explains a refresh the web proxy gave up on in the page's own words, still as the last reading", async () => {
    const view = await renderPresenting(fullBody());
    httpFetch.mockImplementationOnce(
      async () => new Response(PROXY_TIMEOUT_REFUSAL_BODY, { status: 504 })
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId(HOME_REFRESH_ID));
    });
    await waitFor(() =>
      expect(screen.getByTestId("coord-home.strip")).toHaveAttribute(
        "data-stale",
        "true"
      )
    );
    expect(screen.getByTestId("coord-home.kept-reading")).toHaveTextContent(
      `The latest read of coord's project state failed (${COORD_TIMEOUT_TEXT}). Everything below that comes from it is its last reading, not a current one. Machine health is a current read, with its own source.`
    );
    expect(screen.getByTestId("coord-home.strip")).toHaveTextContent(
      `Last failure: ${COORD_TIMEOUT_TEXT}.`
    );
    // Never the refusal's rendered sentence (it carries coord's token), nor
    // the request path the body names.
    expect(document.body.textContent).not.toMatch(
      /coord_timeout|globex|did not answer in time \(/
    );
    expectPresentationSafe(view, {
      captions: HOME_CAPTIONS,
      forbidden: MUST_NOT_APPEAR,
    });
    expect(leakedIdentifiers()).toEqual([]);
  });

  it("(control) the operator reads the same failure in its own words, with no notice and no chip", async () => {
    httpFetch.mockImplementation(async () => jsonResponse(fullBody()));
    render(
      <FixedPresentationMode presenting={false}>
        <CoordHomePage />
      </FixedPresentationMode>
    );
    await waitFor(() =>
      expect(screen.queryByTestId("coord-home.unread")).not.toBeInTheDocument()
    );
    await failRefresh();
    expect(screen.getByTestId("coord-home.strip")).toHaveTextContent(
      "coord.globex.internal"
    );
    expect(screen.queryByTestId("coord-home.kept-reading")).toBeNull();
    expect(document.querySelector("[data-provenance]")).toBeNull();
  });
});

describe("/admin/coord/home — an open row is the record that was opened", () => {
  beforeEach(resetEnvironment);

  /** The needs-you rows' clickable lines, top to bottom. */
  function needsRows(): Element[] {
    return [
      ...screen
        .getByTestId("coord-home.needs-you")
        .querySelectorAll("[data-console-row]"),
    ];
  }

  it.each([
    ["while presenting", true],
    ["for the operator (#1999's own behaviour)", false],
  ] as const)(
    "%s: a poll that removes the row above the open one never opens another record",
    async (_mode, presenting) => {
      httpFetch.mockImplementation(async () => jsonResponse(fullBody()));
      const view = presenting
        ? renderInPresentationMode(<CoordHomePage />, { scope: SCOPE })
        : render(
            <FixedPresentationMode presenting={false}>
              <CoordHomePage />
            </FixedPresentationMode>
          );
      await waitFor(() => expect(needsRows()).toHaveLength(3));
      // Open the approval, the second row.
      fireEvent.click(needsRows()[1]!);
      expect(needsRows()[1]).toHaveAttribute("aria-expanded", "true");

      // The next poll: the oldest question was answered, so the approval
      // moves up and the open question takes its place.
      httpFetch.mockImplementation(async () =>
        jsonResponse(firstDecisionAnsweredBody())
      );
      await act(async () => {
        fireEvent.click(screen.getByTestId(HOME_REFRESH_ID));
      });
      await waitFor(() => expect(needsRows()).toHaveLength(2));
      const [approval, question] = needsRows();
      expect(approval).toHaveTextContent(
        presenting ? /Approval · / : /Approve the deploy/
      );
      // The question now in the open row's place is not shown as opened —
      // its detail would read as the approval the viewer opened.
      expect(question).not.toHaveAttribute("aria-expanded", "true");
      // Whatever stays open is the approval itself (for the operator, a key
      // carrying its position collapses it; presenting does the same).
      expect(
        needsRows().filter((r) => r.getAttribute("aria-expanded") === "true")
      ).toEqual(
        approval!.getAttribute("aria-expanded") === "true" ? [approval] : []
      );
      if ("uiBridge" in view) {
        expectPresentationSafe(view, { forbidden: MUST_NOT_APPEAR });
      }
    }
  );
});

describe("/admin/coord/home — the refresh is a read, registered where it renders", () => {
  beforeEach(resetEnvironment);

  it("registers the refresh button itself, its one action declared read, and pressing it re-reads", async () => {
    const view = await renderPresenting(fullBody());
    if (!("registry" in view.uiBridge)) throw new Error("registry not read");
    const button = screen.getByTestId(HOME_REFRESH_ID);
    expect(button).toHaveAttribute(NAVIGATION_ONLY_ATTRIBUTE);
    const element = view.uiBridge.registry
      .getAllElements()
      .find((e) => e.id === HOME_REFRESH_ID);
    expect(element, "the refresh registration").toBeDefined();
    expect(element!.element).toBe(button);
    expect(
      Object.values(element!.customActions ?? {}).map((a) => [a.id, a.effect])
    ).toEqual([[HOME_REFRESH_ACTION, "read"]]);
    // Every registration the page makes declares a read.
    for (const e of view.uiBridge.registry.getAllElements()) {
      for (const action of Object.values(e.customActions ?? {})) {
        expect(action.effect, `${e.id}.${action.id}`).toBe("read");
      }
    }
    // Firing the action re-reads, like the press.
    const calls = httpFetch.mock.calls.length;
    const action = (element!.customActions ?? {})[HOME_REFRESH_ACTION] as {
      handler: () => Promise<unknown>;
    };
    await act(async () => {
      await action.handler();
    });
    expect(httpFetch.mock.calls.length).toBe(calls + 1);
    expectPresentationSafe(view, { captions: HOME_CAPTIONS });
  });
});

describe("/admin/coord/home?present=1 — the console's page gate renders it", () => {
  beforeEach(resetEnvironment);

  it("is registered presentation-ready, so PresentationPage shows the page instead of withholding it", async () => {
    // The registration (`presentationReadiness.ts`) is what this file is the
    // proof of. Rendered bare, every test above would pass for a page the
    // console never shows: without the entry the layout's gate swaps it for
    // "Shown in the operator view only".
    expect(isPresentationReady("/admin/coord/home")).toBe(true);
    httpFetch.mockImplementation(async () => jsonResponse(fullBody()));
    renderInPresentationMode(
      <PresentationPage>
        <CoordHomePage />
      </PresentationPage>,
      { scope: SCOPE }
    );
    await waitFor(() =>
      expect(screen.queryByTestId("coord-home.unread")).not.toBeInTheDocument()
    );
    expect(screen.queryByTestId("presentation-withheld-page")).toBeNull();
    expect(screen.queryByText(WITHHELD_PAGE_TITLE)).toBeNull();
    expect(screen.getByTestId("coord-home-page")).toBeInTheDocument();
  });
});

describe("/admin/coord/home for the operator — the console is unchanged", () => {
  beforeEach(resetEnvironment);

  it("counts what waits on the operator from the Questions and Gates lists when the needs block was not read", async () => {
    httpFetch.mockImplementation(async () =>
      jsonResponse(fullBody({ needs_me: { state: "not_implemented" } }))
    );
    render(
      <FixedPresentationMode presenting={false}>
        <CoordHomePage />
      </FixedPresentationMode>
    );
    // The counts the Gates and Questions pages read, each linking there.
    const pendingAt = await screen.findByTestId("coord-home.needs-you.counts");
    await waitFor(() =>
      expect(pendingAt).toHaveTextContent("Approvals waiting on you: 0 · Gates")
    );
    expect(pendingAt).toHaveTextContent(
      "Questions, policy gaps and automatic reports waiting on you: 0 · Questions"
    );
    expect(
      within(pendingAt).getByRole("link", { name: "Questions" })
    ).toHaveAttribute("href", "/admin/coord/questions");
    expect(
      within(pendingAt).getByRole("link", { name: "Gates" })
    ).toHaveAttribute("href", "/admin/coord/gates?view=needs-operator");
  });

  it("shows every carrier verbatim, the raw lines, the titles and the answer link; no captions, no chips", async () => {
    httpFetch.mockImplementation(async () => jsonResponse(fullBody()));
    render(
      <FixedPresentationMode presenting={false}>
        <CoordHomePage />
      </FixedPresentationMode>
    );
    await waitFor(() =>
      expect(screen.queryByTestId("coord-home.unread")).not.toBeInTheDocument()
    );
    expect(document.querySelector("[data-presentation-caption]")).toBeNull();
    expect(document.querySelector("[data-provenance]")).toBeNull();
    expect(document.querySelector('[data-redacted="true"]')).toBeNull();
    expect(screen.getByTestId("coord-home.strip.tenant")).toHaveTextContent(
      `Tenant: ${TENANT_NAME}`
    );
    expect(screen.getByTestId("coord-home.strip.tenant")).toHaveAttribute(
      "title",
      TENANT_ID
    );
    const needs = screen.getByTestId("coord-home.needs-you");
    expect(needs).toHaveTextContent(
      "Ship the Acme Corp pilot before the audit?"
    );
    expect(
      screen.getByTestId("coord-home.needs-you.by-domain")
    ).toHaveTextContent(
      `By kind of decision: ${CLIENT_DOMAIN} 1 · operator approval gate 1 · quarterly board pack 1`
    );
    const detail = expandRow(needs, "Ship the Acme Corp pilot");
    expect(
      within(detail).getByTestId("coord-home.needs-you.answer")
    ).toHaveAttribute("href", `/admin/coord/questions/${QUESTION_ID}`);
    expect(detail.querySelector("[data-console-raw]")).toHaveTextContent(
      QUESTION_ID
    );
    expect(detail).toHaveTextContent(
      "Blocks: 2026-10-01-acme-pilot-rollout, phase the Acme phase"
    );
    const degrading = screen.getByTestId("coord-home.degrading");
    expect(degrading).toHaveTextContent(HOST_BUILD);
    expect(degrading).toHaveTextContent(
      `A runner stopped answering on ${HOST_BUILD}`
    );
    // Every drill is the operator's link, whether or not its page could be
    // presented.
    expect(
      within(expandRow(degrading, FOREIGN_REPO)).getByRole("link", {
        name: /Open pipeline/,
      })
    ).toHaveAttribute("href", "/admin/coord/pipeline");
    expect(
      screen.getByTestId("coord-home.degrading.incomplete")
    ).toHaveAttribute("title");
    const onTrack = screen.getByTestId("coord-home.on-track");
    expect(onTrack).toHaveTextContent("acme-partner/secret-repo");
    expect(
      screen.getByTestId("coord-home.on-track.initiative")
    ).toHaveTextContent(
      "Status live · from 2026-10-01 · ends when Acme Corp signs"
    );
    // A source the page's table does not label reads as coord's identifier
    // for the operator, exactly as #1999 renders it.
    openSourcesRead();
    expect(screen.getByTestId("coord-home.does-not-know")).toHaveTextContent(
      "Coord.example feed visibility (kinds this caller can be served)"
    );
    // A source the table labels reads in its words for the operator too, its
    // raw id in the row's title.
    expect(screen.getByTestId("coord-home.does-not-know")).toHaveTextContent(
      "Which infrastructure alerts the operator can be shown"
    );
    expect(
      screen.getByTestId("coord-home.does-not-know").textContent
    ).not.toContain(UNLABELLED_SOURCE);
    expect(
      document.querySelector(`[title="${UNLABELLED_FEED_SOURCE}"]`)
    ).not.toBeNull();
    // The operator's row keys are the page's own.
    expect(
      document.querySelector(`[data-row-key*="${QUESTION_ID}"]`)
    ).not.toBeNull();
  });
});

describe("/admin/coord/home?present=1 — remediation on the collapsed view (q4)", () => {
  it("says who is acting on each open row, and the tally, in words — never coord's response token", async () => {
    const view = await renderPresenting(fullBody());
    const region = screen.getByTestId("coord-home.degrading");
    expect(
      region.querySelector('[data-console-row][aria-expanded="true"]')
    ).toBeNull();
    const tally = screen.getByTestId("coord-home.degrading.remediation");
    expect(tally).toHaveTextContent(/^Of (the )?\d+ open( shown)?: /);
    expect(tally).toHaveTextContent(/with an agent response bound/);
    for (const reason of within(region).getAllByTestId("row-reason")) {
      expect(reason.textContent ?? "").not.toMatch(/agent:|operator:/);
    }
    expect(document.body.textContent ?? "").not.toMatch(/agent:runner_restart/);
    expectPresentationSafe(view, { forbidden: MUST_NOT_APPEAR });
  });

  it("names the no-recorded-change units under the list with no disclosure opened (q7)", async () => {
    const view = await renderPresenting(fullBody());
    expect(
      screen.getByTestId("coord-home.on-track.no-recorded-change")
    ).toHaveTextContent(FIRST_PARTY_UNIT_TITLE);
    expectPresentationSafe(view, { forbidden: MUST_NOT_APPEAR });
  });
});

describe("/admin/coord/home?present=1 — a detection-bound source, from a body of its own", () => {
  beforeEach(resetEnvironment);

  // Built here, not from the presentation fixture's builders, so this pins
  // the page's own labelling of a `detection_bound:<plane>` row rather than
  // anything a shared fixture happens to carry.
  function detectionBody() {
    return {
      schema: 1,
      generated_at: new Date().toISOString(),
      tenant_id: TENANT_ID,
      scope: "operator",
      does_not_know: [
        {
          source: "detection_bound:merge_train",
          state: "read",
          freshness_bound_secs: 3600,
          as_of: new Date().toISOString(),
        },
        { source: "detection_bound:cloud_service", state: "unknown" },
      ],
    };
  }

  it("presenting: a detection-bound source is labelled through the page with an independent body", async () => {
    await renderPresenting(detectionBody());
    const region = screen.getByTestId("coord-home.does-not-know");
    expect(region).toHaveTextContent(
      "Time for a fault on merge train to reach this view"
    );
    expect(region).toHaveTextContent(
      "Time for a fault on cloud service to reach this view"
    );
    expect(region).not.toHaveTextContent(UNLABELLED_SOURCE);
  });
});
