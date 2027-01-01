/**
 * The Delivery tab's verdict card in both modes (plan
 * `2026-10-23-console-presentation-spaces` Phase 5, D3.2 and D3.3).
 *
 * The lookup is a read, so it stays live in presentation mode. What changes is
 * what renders: a cited PR's repository — and its outbound link, whose URL
 * names it — and a deploy target show only when the tenant's presentation
 * scope clears them against their repository, and the raw JSON toggle is
 * `OperatorOnly`. The operator sees everything.
 *
 * The verdict is the page's own Spec CI stub with three cited PRs (one
 * first-party, one foreign, one with coord's bare repository name) and two
 * deploy targets (one first-party, one foreign) put in its place.
 *
 * In both modes the card's sentences hold after the read they describe: a
 * staleness is the verdict's when read, the data's own source is not labelled
 * like the chip's reader, and a verdict kept after a failed read is the last
 * one read.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UIBridgeProvider } from "@qontinui/ui-bridge/react";
import type { PresentationScopeState } from "@/components/presentation";
import {
  expectPresentationSafe,
  renderInPresentationMode,
} from "@/test/presentation";
import type { DeliveryVerdictResponse } from "../_lib/types";

const state = vi.hoisted(() => ({
  verdict: undefined as unknown,
  /** When set, a lookup fails with this error instead of answering. */
  error: null as unknown,
  /**
   * With `error` set: react-query still holds the verdict an earlier read
   * returned, as it does when a refetch fails.
   */
  retained: false,
}));

vi.mock("../_hooks/useDeliveryVerdict", () => ({
  useDeliveryVerdict: (slug: string) => {
    const asked = slug.trim() !== "";
    const failed = asked && state.error !== null;
    const held = asked && (!failed || state.retained);
    return {
      data: held ? state.verdict : undefined,
      isLoading: false,
      isError: failed,
      error: failed ? state.error : null,
      isFetching: false,
      dataUpdatedAt: held ? Date.parse("2026-10-23T12:00:00Z") : 0,
    };
  },
}));

import { DeliveryVerdictCard } from "./DeliveryVerdictCard";

const SPEC = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../../specs/pages/digital-twin/state-machine.derived.json"
    ),
    "utf-8"
  )
) as { metadata: { routeStubs: { urlPattern: string; body: unknown }[] } };

const SLUG = "2026-06-15-twin-delivery-verdict-completion-view";

function verdict(): DeliveryVerdictResponse {
  const stub = SPEC.metadata.routeStubs.find(
    (s) => s.urlPattern === "**/api/v1/digital-twin/delivery/verdict**"
  );
  if (!stub) throw new Error("the spec stubs no delivery verdict");
  const body = structuredClone(stub.body) as DeliveryVerdictResponse;
  const components = body.verdict.components as Record<string, unknown>;
  components.prs = [
    { repo: "qontinui/qontinui-web", pr: 101, merged: true, branch: "a" },
    { repo: "acme-corp/portal", pr: 7, merged: true, branch: "b" },
    { repo: "qontinui-coord", pr: 655, merged: true, branch: "c" },
  ];
  components.deployed_envs = [
    {
      surface: "vercel",
      target: "web-production",
      repo: "qontinui/qontinui-web",
      in_sync: true,
      lag_seconds: 0,
      drift_class: "none",
      deployed_sha: "abc1234",
      observed_age_seconds: 30,
    },
    {
      surface: "ecs",
      target: "acme-portal-prod",
      repo: "acme-corp/portal",
      in_sync: false,
      lag_seconds: 60,
      drift_class: "lagging",
      deployed_sha: "def5678",
      observed_age_seconds: 30,
    },
  ];
  return body;
}

/** The tenant's scope: its own owner first-party, a client's name confidential. */
const SCOPE: PresentationScopeState = {
  status: "ready",
  scope: { firstPartyOwners: ["qontinui"], confidentialTerms: ["Acme Corp"] },
};

function WithBridge({ children }: { children: ReactNode }) {
  return <UIBridgeProvider>{children}</UIBridgeProvider>;
}

async function ask() {
  const user = userEvent.setup();
  await user.type(
    screen.getByPlaceholderText(/approach-d-conductor-engine/),
    SLUG
  );
  await user.click(screen.getByRole("button", { name: /look up/i }));
}

async function lookUp() {
  await ask();
  await screen.findByText("Cited PRs");
}

/** The same lookup, in the words shown while presenting. */
async function lookUpPresenting() {
  await ask();
  await screen.findByText("Pull requests");
}

function envTargets(): string[] {
  return screen
    .getAllByTestId("delivery-env-target")
    .map((el) => el.textContent ?? "");
}

beforeEach(() => {
  state.verdict = verdict();
  state.error = null;
  state.retained = false;
});

/** A host and a client named only in the upstream error body. */
const HOST = "coord.internal.acme-corp.example";
const LEAKY = new Error(
  `GET /api/v1/digital-twin/delivery/verdict?work_unit_slug=${SLUG} failed: 502 - upstream https://${HOST}:8443 refused the connection for Acme Corp`
);

describe("DeliveryVerdictCard — operator mode", () => {
  it("shows every cited PR's repository and link, every deploy target, and the raw JSON", async () => {
    render(<DeliveryVerdictCard />, { wrapper: WithBridge });
    await lookUp();
    expect(screen.getByText("acme-corp/portal")).toBeInTheDocument();
    expect(
      document.querySelector(
        'a[href="https://github.com/acme-corp/portal/pull/7"]'
      )
    ).not.toBeNull();
    expect(envTargets()).toEqual([
      "vercel · web-production",
      "ecs · acme-portal-prod",
    ]);
    expect(
      screen.getByRole("button", { name: /show raw data/i })
    ).toBeInTheDocument();
  });
});

describe("DeliveryVerdictCard — presentation mode", () => {
  it("shows a first-party repository with its link, and withholds every other", async () => {
    const view = renderInPresentationMode(<DeliveryVerdictCard />, {
      scope: SCOPE,
    });
    await lookUpPresenting();

    expect(screen.getByText("qontinui/qontinui-web")).toBeInTheDocument();
    expect(
      document.querySelector(
        'a[href="https://github.com/qontinui/qontinui-web/pull/101"]'
      )
    ).not.toBeNull();

    // The foreign repository: no name, no link — only its PR number.
    expect(document.body.innerHTML).not.toMatch(/acme/i);
    expect(screen.getByText("#7")).toBeInTheDocument();
    // coord's bare name proves no owner: withheld, and not linked.
    expect(document.querySelector('a[href*="qontinui-coord"]')).toBeNull();
    expect(
      screen.getAllByText("Repository · area unknown · merged · age unknown")
    ).toHaveLength(2);

    expectPresentationSafe(view);
  });

  it("shows a first-party deploy target and withholds a client's", async () => {
    renderInPresentationMode(<DeliveryVerdictCard />, { scope: SCOPE });
    await lookUpPresenting();
    expect(envTargets()).toEqual([
      "Website · web-production",
      "Cloud service · Place it runs · area unknown · different version running · age unknown",
    ]);
  });

  it.each([
    ["unknown", "abc1234"],
    ["in_sync", null],
    ["in_flight", null],
  ])(
    "does not call an unread target out of date (%s, %s)",
    async (cls, sha) => {
      const { components } = (state.verdict as DeliveryVerdictResponse).verdict;
      const [env] = (components as { deployed_envs: Record<string, unknown>[] })
        .deployed_envs;
      Object.assign(env!, {
        in_sync: false,
        drift_class: cls,
        deployed_sha: sha,
      });
      renderInPresentationMode(<DeliveryVerdictCard />, { scope: SCOPE });
      await lookUpPresenting();
      const row = screen
        .getAllByTestId("delivery-env-target")[0]!
        .closest("li")!;
      expect(row).toHaveTextContent("not known");
      expect(row).not.toHaveTextContent("version is running");
    }
  );

  it.each([
    [
      "the overlay's reason",
      { staleness_inputs: { deploy_overlay_unavailable_reason: "ecs: 403" } },
      "Where it is running could not be read.",
    ],
    [
      "the answer's error",
      { error: "pool timed out" },
      "Where it is running could not be read.",
    ],
    [
      "no reason",
      {},
      "The coordination service listed no place this runs. That does not show whether it is running.",
    ],
  ])("says what an empty list means, with %s", async (_why, over, said) => {
    const { components } = (state.verdict as DeliveryVerdictResponse).verdict;
    Object.assign(components!, { deployed_envs: [] }, over);
    const view = renderInPresentationMode(<DeliveryVerdictCard />, {
      scope: SCOPE,
    });
    await lookUpPresenting();
    expect(screen.getByTestId("delivery-envs")).toHaveTextContent(said);
    expectPresentationSafe(view, { forbidden: ["ecs: 403", "pool timed out"] });
  });

  it("gives an unread target the hollow dot of an unknown, not the out-of-date one", async () => {
    const { components } = (state.verdict as DeliveryVerdictResponse).verdict;
    const [env] = (components as { deployed_envs: Record<string, unknown>[] })
      .deployed_envs;
    Object.assign(env!, { in_sync: false, drift_class: "unknown" });
    renderInPresentationMode(<DeliveryVerdictCard />, { scope: SCOPE });
    await lookUpPresenting();
    const [unread, outOfDate] = screen.getAllByTestId("delivery-env-dot");
    expect(unread).toHaveClass("border");
    expect(unread).not.toHaveClass("bg-amber-500");
    expect(outOfDate).toHaveClass("bg-amber-500");
  });

  it("rates no trust in a reading that covered nothing", async () => {
    Object.assign((state.verdict as DeliveryVerdictResponse).verdict, {
      coverage: 0,
      credibility: 0.9,
    });
    renderInPresentationMode(<DeliveryVerdictCard />, { scope: SCOPE });
    await lookUpPresenting();
    expect(document.body).toHaveTextContent("no trust rating");
    expect(document.body).not.toHaveTextContent("90%");
    expect(
      screen.getByTestId("delivery-verdict-envelope")
    ).not.toHaveTextContent(/when read/);
  });

  it("withholds every repository and target while the scope is unknown", async () => {
    renderInPresentationMode(<DeliveryVerdictCard />);
    await lookUpPresenting();
    expect(screen.queryByText("qontinui/qontinui-web")).toBeNull();
    expect(document.querySelector('a[href*="github.com"]')).toBeNull();
    expect(envTargets()).toEqual([
      "Website · Place it runs · area unknown · declared version running · age unknown",
      "Cloud service · Place it runs · area unknown · different version running · age unknown",
    ]);
  });

  it("holds back the raw JSON an agent receives", async () => {
    const view = renderInPresentationMode(<DeliveryVerdictCard />, {
      scope: SCOPE,
    });
    await lookUpPresenting();
    expect(screen.queryByRole("button", { name: /raw data/i })).toBeNull();
    expect(
      screen.queryByText(/The exact JSON an AI agent receives/)
    ).toBeNull();
    expectPresentationSafe(view);
  });
});

describe("DeliveryVerdictCard — a failed lookup", () => {
  it("gives the operator the failing read's own message", async () => {
    state.error = LEAKY;
    render(<DeliveryVerdictCard />, { wrapper: WithBridge });
    await ask();
    expect(
      await screen.findByTestId("delivery-verdict-error")
    ).toHaveTextContent(HOST);
  });

  it("says only the cause its HTTP status gives in presentation mode", async () => {
    state.error = LEAKY;
    const view = renderInPresentationMode(<DeliveryVerdictCard />, {
      scope: SCOPE,
    });
    await ask();
    expect(
      await screen.findByTestId("delivery-verdict-error")
    ).toHaveTextContent(
      /^The delivery record could not be read \(the service reported an error\)\.$/
    );
    expectPresentationSafe(view, { forbidden: [HOST, "acme"] });
  });
});

describe("DeliveryVerdictCard — coord's unit status and internal id", () => {
  /** A status a tenant wrote, naming a client. */
  const OPAQUE = "waiting-on-acme-corp-legal";
  const PLAN_ID = "0b9d6a54-1c2e-4f3a-8b7d-5e6f7a8b9c0d";

  function components(): Record<string, unknown> {
    return (state.verdict as DeliveryVerdictResponse).verdict
      .components as Record<string, unknown>;
  }

  it("shows the operator coord's own status and, with no slug, its internal id", async () => {
    components().status = OPAQUE;
    components().slug = null;
    components().plan_id = PLAN_ID;
    render(<DeliveryVerdictCard />, { wrapper: WithBridge });
    await lookUp();
    expect(screen.getAllByText(new RegExp(OPAQUE)).length).toBe(2);
    expect(screen.getByText(PLAN_ID)).toBeInTheDocument();
  });

  it("says an unrecognised status in the console's fixed words, in the fact and the sentence", async () => {
    components().status = OPAQUE;
    const view = renderInPresentationMode(<DeliveryVerdictCard />, {
      scope: SCOPE,
    });
    await lookUpPresenting();
    const fact = screen.getByText("Status").closest("div")!;
    expect(fact).toHaveTextContent(/^Status\s*Status unknown$/);
    expect(
      screen.getByText(/Status “Status unknown”; 3 pull requests, all merged\./)
    ).toBeInTheDocument();
    expectPresentationSafe(view, { forbidden: [OPAQUE, "acme"] });
  });

  it("keeps a recognised status's own word", async () => {
    // The stub's own status, `shipped`.
    const view = renderInPresentationMode(<DeliveryVerdictCard />, {
      scope: SCOPE,
    });
    await lookUpPresenting();
    const fact = screen.getByText("Status").closest("div")!;
    expect(fact).toHaveTextContent(/^Status\s*Shipped$/);
    expectPresentationSafe(view);
  });

  it("shows a dash, not coord's internal id, when the verdict names no slug", async () => {
    components().slug = null;
    components().plan_id = PLAN_ID;
    const view = renderInPresentationMode(<DeliveryVerdictCard />, {
      scope: SCOPE,
    });
    await lookUpPresenting();
    const fact = screen.getByText("Work").closest("div")!;
    expect(fact).toHaveTextContent(/^Work\s*—$/);
    expectPresentationSafe(view, { forbidden: [PLAN_ID] });
  });
});

describe("DeliveryVerdictCard — what it says of a read, after that read", () => {
  /** Each mode's render of the card, with a verdict looked up. */
  const MODES = [
    [
      "operator",
      () => {
        render(<DeliveryVerdictCard />, { wrapper: WithBridge });
        return null;
      },
      {
        lookUp,
        stale: "45s stale",
        sentence:
          "its data was 45s stale when read, from coord_delivery_join_live.",
        ageLabel: "Freshness when read",
        observed: "30s stale when read",
        dataSource: "coord_delivery_join_live",
      },
    ],
    [
      "presenting",
      () => renderInPresentationMode(<DeliveryVerdictCard />, { scope: SCOPE }),
      {
        lookUp: lookUpPresenting,
        stale: "45 s old",
        sentence:
          "The reading counts as covering 100% of it, with a trust rating of 95%, and was 45 s old when read.",
        ageLabel: "Age when read",
        observed: "30 s old when read",
        // A code: the operator's alone, under any label.
        dataSource: null,
      },
    ],
  ] as const;

  /** The value of the fact labelled exactly `label`, or `null` without one. */
  function fact(label: string): string | null {
    const dt = [...document.querySelectorAll("dt")].find(
      (el) => el.textContent === label
    );
    return dt?.nextElementSibling?.textContent ?? null;
  }

  for (const [mode, renderCard, said] of MODES) {
    it(`words each staleness as of its read, never as an age now · ${mode}`, async () => {
      (state.verdict as DeliveryVerdictResponse).verdict.staleness_seconds = 45;
      const view = renderCard();
      await said.lookUp();
      const envelope = screen.getByTestId("delivery-verdict-envelope");
      expect(envelope).toHaveTextContent(`${said.stale} when read`);
      expect(document.body).toHaveTextContent(said.sentence);
      expect(fact(said.ageLabel)).toBe(said.stale);
      expect(fact("Freshness")).toBeNull();
      // Each deploy observation's age, as of the same read.
      for (const row of screen.getAllByTestId("delivery-env-target")) {
        expect(row.closest("li")).toHaveTextContent(said.observed);
      }
      expect(document.body.textContent).not.toMatch(/data is \d|data is live/);
      if (view) expectPresentationSafe(view);
    });

    it(`says a verdict computed live was live when read · ${mode}`, async () => {
      // coord omits a DriftVerdict's staleness on an answer it computed live.
      delete (state.verdict as DeliveryVerdictResponse).verdict
        .staleness_seconds;
      const view = renderCard();
      await said.lookUp();
      expect(screen.getByTestId("delivery-verdict-envelope")).toHaveTextContent(
        "live when read"
      );
      expect(fact(said.ageLabel)).toBe("live");
      if (view) expectPresentationSafe(view);
    });

    it(`labels the data's own source apart from the chip that names its reader · ${mode}`, async () => {
      const view = renderCard();
      await said.lookUp();
      expect(fact("Data source")).toBe(said.dataSource);
      expect(fact("Source")).toBeNull();
      if (view) expectPresentationSafe(view);
    });

    it(`introduces a verdict kept after a failed read as the last one read, the failure first · ${mode}`, async () => {
      state.error = LEAKY;
      state.retained = true;
      const view = renderCard();
      await said.lookUp();
      const failure = screen.getByTestId("delivery-verdict-error");
      const lead = screen.getByTestId("delivery-verdict-retained");
      const envelope = screen.getByTestId("delivery-verdict-envelope");
      expect(lead).toHaveTextContent(/^As last read, before that failure:$/);
      // The failure leads, then the lead, then the verdict it introduces.
      expect(
        failure.compareDocumentPosition(lead) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(
        lead.compareDocumentPosition(envelope) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      if (view) expectPresentationSafe(view, { forbidden: [HOST, "acme"] });
    });
  }

  it("has no lead line over a verdict the latest read returned", async () => {
    render(<DeliveryVerdictCard />, { wrapper: WithBridge });
    await lookUp();
    expect(screen.queryByTestId("delivery-verdict-retained")).toBeNull();
  });
});

/**
 * What the badge says of the work, and the presented sentence beside it. The
 * class alone does not say "landed": coord sends `none` for work that was
 * replaced and for work that has not shipped as well.
 */
describe("DeliveryVerdictCard — the badge", () => {
  const TERMINAL = "delivery:terminal_status";
  const UNSTAMPED = "delivery:merged_but_unstamped";
  interface Said {
    operator: string;
    presented: string;
    sentence: string;
  }
  interface Case extends Said {
    drift: string;
    subclass?: string;
    allMerged?: boolean;
  }
  const closed: Said = {
    operator: "Closed",
    presented: "Closed",
    sentence: "This work was replaced or dropped.",
  };
  const landed: Said = {
    operator: "Landed",
    presented: "Landed",
    sentence: "It has landed.",
  };
  const notLanded: Said = {
    operator: "Not landed",
    presented: "Not landed",
    sentence:
      "This work does not count as landed, and the record does not claim it does.",
  };
  const inFlight: Said = {
    operator: "In flight",
    presented: "In flight",
    sentence: "Work is under way.",
  };
  const notRecorded: Said = {
    operator: "In flight",
    presented: "Landed, not recorded",
    sentence: "The changes have landed; the record does not say so yet.",
  };
  const DISAGREE =
    "The record says it shipped, but its pull requests do not show that.";
  const CASES: readonly Case[] = [
    // Replaced work is closed even where its own pull requests all merged.
    { drift: "none", subclass: TERMINAL, allMerged: true, ...closed },
    { drift: "ok", subclass: TERMINAL, allMerged: false, ...closed },
    { drift: "in_sync", subclass: TERMINAL, ...closed },
    { drift: "none", allMerged: true, ...landed },
    { drift: "ok", allMerged: true, ...landed },
    { drift: "in_sync", allMerged: true, ...landed },
    { drift: "none", allMerged: false, ...notLanded },
    // Not said is neither a landing nor the lack of one.
    {
      drift: "in_sync",
      operator: "Unknown",
      presented: "Unknown",
      sentence: "Whether it landed is not known.",
    },
    { drift: "pending", subclass: UNSTAMPED, allMerged: true, ...notRecorded },
    { drift: "in_flight", subclass: UNSTAMPED, ...notRecorded },
    { drift: "pending", allMerged: false, ...inFlight },
    { drift: "in_flight", allMerged: false, ...inFlight },
    {
      drift: "active_negation",
      operator: "Disagreement",
      presented: "Records disagree",
      sentence: DISAGREE,
    },
    {
      drift: "divergent",
      operator: "Diverged",
      presented: "Records disagree",
      sentence: DISAGREE,
    },
    {
      drift: "unknown",
      operator: "Unknown",
      presented: "Unknown",
      sentence: "Whether it landed is not known.",
    },
    {
      drift: "unknown",
      subclass: "delivery:plan_not_registered",
      operator: "Unknown",
      presented: "Not on record",
      sentence: "No piece of work is on record under that name.",
    },
    {
      drift: "some_new_class",
      subclass: "delivery:some_new_subclass",
      operator: "some_new_class",
      presented: "Not classified",
      sentence:
        "The record is in a state this page has no plain words for yet.",
    },
  ];

  function arrange({ drift, subclass, allMerged }: Case) {
    const body = verdict();
    body.verdict.drift_class = drift;
    body.verdict.drift_subclass = subclass;
    const components = body.verdict.components as Record<string, unknown>;
    components.all_merged = allMerged;
    state.verdict = body;
  }

  /** The badge itself, not a sentence that uses the same word. */
  const badge = (word: string) =>
    screen.getByText(word, { exact: true, selector: ".rounded-full" });

  for (const c of CASES) {
    const when = [
      c.drift,
      c.subclass,
      `all merged: ${c.allMerged ?? "not said"}`,
    ]
      .filter(Boolean)
      .join(", ");

    it(`${when} · operator: ${c.operator}`, async () => {
      arrange(c);
      render(<DeliveryVerdictCard />, { wrapper: WithBridge });
      await lookUp();
      expect(badge(c.operator)).toBeInTheDocument();
      if (c.subclass) {
        expect(screen.getByText(c.subclass)).toBeInTheDocument();
      }
    });

    it(`${when} · presenting: ${c.presented}`, async () => {
      arrange(c);
      const view = renderInPresentationMode(<DeliveryVerdictCard />, {
        scope: SCOPE,
      });
      await lookUpPresenting();
      expect(badge(c.presented)).toBeInTheDocument();
      expect(document.body).toHaveTextContent(c.sentence);
      expect(document.body).not.toHaveTextContent(/delivery:|some_new/);
      expectPresentationSafe(view);
    });
  }
});
