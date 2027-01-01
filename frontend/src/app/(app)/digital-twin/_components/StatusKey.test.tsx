/**
 * "Status key": what each status word means and how many parts read it now
 * (plan `2026-12-24-digital-twin-presented-wording-and-catalogue-names` D4).
 * Offered only while presenting. A count is of a reading: with none held it
 * is UNKNOWN, never 0. The dialogs are real.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectPresentationSafe,
  renderInPresentationMode,
} from "@/test/presentation";
import type {
  CellStatus,
  SubspaceProbe,
  SubspacesProbeResponse,
} from "../_lib/types";

const state = vi.hoisted(() => ({
  probe: {} as Record<string, unknown>,
  catalog: undefined as unknown,
  /** How often the probe's hook was called. */
  probeCalls: 0,
}));

vi.mock("../_hooks/useDigitalTwinSubspaces", () => ({
  useDigitalTwinSubspaces: () => {
    state.probeCalls += 1;
    return state.probe;
  },
}));
vi.mock("../_hooks/useTwinCatalog", () => ({
  useTwinCatalog: () => ({ data: state.catalog }),
}));
vi.mock("../_hooks/useSubspaceRaw", () => ({
  useSubspaceRaw: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("@qontinui/ui-bridge/react", () => ({
  useUIElement: () => ({ ref: () => {} }),
}));

import { manifest } from "../_lib/resolve";
import { MANIFEST_SNAPSHOT_IDS, catalogDeclaring } from "../_lib/test-catalog";
import { StatusKey } from "./StatusKey";
import { SubspaceIndex } from "./SubspaceIndex";

const UI_BRIDGE = {
  unobservable: "StatusKey.test.tsx mocks @qontinui/ui-bridge/react",
} as const;

/** These parts read an unhappy status; every other one reads Live. */
const UNHAPPY: Readonly<Record<string, SubspaceProbe["status"]>> = {
  [MANIFEST_SNAPSHOT_IDS[0]!]: "blind",
  [MANIFEST_SNAPSHOT_IDS[1]!]: "error",
  [MANIFEST_SNAPSHOT_IDS[2]!]: "partial",
  [MANIFEST_SNAPSHOT_IDS[3]!]: "partial",
};

const ANSWER: SubspacesProbeResponse = {
  subspaces: MANIFEST_SNAPSHOT_IDS.map((id) => ({
    id,
    status: UNHAPPY[id] ?? "implemented",
  })),
  probed: MANIFEST_SNAPSHOT_IDS.length,
  restricted: false,
};

/** Each status with its presented word, in the order the key lists them. */
const WORDS: readonly (readonly [CellStatus, string])[] = [
  ["implemented", "Read in full"],
  ["partial", "Read in part"],
  ["served", "Read, not scored"],
  ["blind", "No clear reading"],
  ["error", "Read failed"],
  ["not-served", "Reading missing"],
  ["interactive", "Not asked here"],
  ["unprobed", "Listed, not read"],
  ["restricted", "Not shared"],
  ["probing", "Reading…"],
  ["unknown", "UNKNOWN"],
  ["planned", "Watch planned"],
  ["not-built", "Not watched yet"],
];

/** The statuses only a live answer can give. */
const LIVE_ONLY: readonly CellStatus[] = [
  "implemented",
  "partial",
  "served",
  "blind",
  "error",
  "restricted",
];

function setProbe(overrides: Record<string, unknown> = {}) {
  state.probe = {
    data: ANSWER,
    isLoading: false,
    isError: false,
    error: null,
    dataUpdatedAt: Date.now(),
    errorUpdatedAt: 0,
    ...overrides,
  };
}

const FAILURE = new Error(
  "GET /api/v1/digital-twin/subspaces failed: 502 - secret upstream text"
);

beforeEach(() => {
  setProbe();
  state.catalog = catalogDeclaring(MANIFEST_SNAPSHOT_IDS);
  state.probeCalls = 0;
});

const trigger = () => screen.getByTestId("digital-twin-open-status-key");
const count = (status: CellStatus) =>
  screen.getByTestId(`digital-twin-status-key-${status}-count`);

async function openKey() {
  const user = userEvent.setup();
  const view = renderInPresentationMode(<StatusKey />, { uiBridge: UI_BRIDGE });
  await user.click(trigger());
  return { user, view };
}

describe("the status key", () => {
  it("is not there for the operator", () => {
    render(<StatusKey />);
    expect(screen.queryByTestId("digital-twin-open-status-key")).toBeNull();
    expect(document.body).not.toHaveTextContent("Status key");
  });

  it("lists every status word once under its heading, and says what the word is about", async () => {
    const { view } = await openKey();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleName("What the status words mean");
    expect(dialog).toHaveAccessibleDescription(
      "The word says whether the twin can read a part, not whether the part is healthy or how old the reading is. The dot's colour repeats the word."
    );
    expect(
      within(dialog)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent)
    ).toEqual([
      "Gave a reading",
      "Should answer, but gives no clear reading",
      "Not known here",
      "Cannot be read yet",
    ]);
    const rows = within(dialog).getAllByRole("listitem");
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual(
      WORDS.map(([status]) => `digital-twin-status-key-${status}`)
    );
    for (const [i, [, word]] of WORDS.entries()) {
      expect(within(rows[i]!).getByText(word, { exact: true })).toBeVisible();
    }
    expect(dialog).toHaveTextContent(
      /The coordination service is the system that keeps track of the agents' work and supplies these readings\. A trust rating is how far the coordination service says a reading can be relied on; this page does not check it\. 'Not scored' means the part answered with a report that carries no rating\.$/
    );
    // The date is the live reading's; the page's own list carries none.
    expect(dialog).toHaveTextContent(
      "The parts that are not read live take their status from this page's own list, which carries no date."
    );
    expectPresentationSafe(view);
  });

  it("reads the probe only while it is open", async () => {
    const user = userEvent.setup();
    renderInPresentationMode(<StatusKey />, { uiBridge: UI_BRIDGE });
    expect(state.probeCalls).toBe(0);
    await user.click(trigger());
    expect(state.probeCalls).toBeGreaterThan(0);
  });

  it("gives the focus back to its button when it is closed", async () => {
    const { user } = await openKey();
    await user.click(screen.getByTestId("digital-twin-close-status-key"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(trigger()).toHaveFocus());
  });
});

describe("the status key's counts", () => {
  it('are those of the statuses "All parts" shows', async () => {
    const user = userEvent.setup();
    const index = renderInPresentationMode(<SubspaceIndex />, {
      uiBridge: UI_BRIDGE,
    });
    await user.click(screen.getByTestId("digital-twin-open-index"));
    const entries = [
      ...document.querySelectorAll('li [data-testid^="digital-twin-index-"]'),
    ].map((entry) => entry.textContent!);
    expect(entries).toHaveLength(manifest.subspaces.length);
    index.unmount();

    const tally = new Map<CellStatus, number>();
    for (const text of entries) {
      // No word ends another, so one word at most ends an entry.
      const [status] = WORDS.find(([, word]) => text.endsWith(word))!;
      tally.set(status, (tally.get(status) ?? 0) + 1);
    }

    await openKey();
    for (const [status] of WORDS) {
      const parts = tally.get(status) ?? 0;
      expect(count(status).textContent, status).toBe(
        `${parts} ${parts === 1 ? "part" : "parts"}`
      );
    }
    expect(count("blind")).toHaveTextContent(/^1 part$/);
    expect(count("partial")).toHaveTextContent(/^2 parts$/);
    expect(count("served")).toHaveTextContent(/^0 parts$/);
  });

  it("are UNKNOWN with the reason, never 0, while the probe holds no reading", async () => {
    setProbe({
      data: undefined,
      isError: true,
      error: FAILURE,
      dataUpdatedAt: 0,
      errorUpdatedAt: Date.now(),
    });
    await openKey();
    const notice = screen.getByTestId("digital-twin-status-key-unread");
    expect(notice).toHaveTextContent(
      "The live reading could not be fetched (the service reported an error), so the counts of parts read live are UNKNOWN below."
    );
    expect(notice).not.toHaveTextContent("secret upstream text");
    for (const status of LIVE_ONLY) {
      expect(count(status), status).toHaveTextContent(/^UNKNOWN$/);
      expect(
        count(status).querySelector("[title]")?.getAttribute("title"),
        status
      ).toContain("could not be fetched (the service reported an error)");
    }
    // Those parts are what reads UNKNOWN now, and that much is known.
    expect(count("unknown")).toHaveTextContent(
      `${MANIFEST_SNAPSHOT_IDS.length} parts`
    );
    expect(count("not-built")).toHaveTextContent(/^\d+ parts?$/);
  });

  it("are UNKNOWN with the reason when every reading is refused", async () => {
    setProbe({
      data: {
        subspaces: MANIFEST_SNAPSHOT_IDS.map((id) => ({
          id,
          status: "restricted",
        })),
        probed: MANIFEST_SNAPSHOT_IDS.length,
        restricted: true,
      },
    });
    await openKey();
    expect(
      screen.getByTestId("digital-twin-status-key-unread")
    ).toHaveTextContent(
      "The coordination service does not share the twin's live readings with this workspace, so the counts of parts read live are UNKNOWN below."
    );
    for (const status of LIVE_ONLY) {
      expect(count(status), status).toHaveTextContent(/^UNKNOWN$/);
    }
  });

  it("say that the first reading is being made", async () => {
    setProbe({ data: undefined, isLoading: true, dataUpdatedAt: 0 });
    await openKey();
    for (const status of LIVE_ONLY) {
      expect(count(status), status).toHaveTextContent(/^reading…$/);
    }
    expect(count("probing")).toHaveTextContent(
      `${MANIFEST_SNAPSHOT_IDS.length} parts`
    );
    expect(screen.queryByTestId("digital-twin-status-key-unread")).toBeNull();
  });

  it("keep the last answer after a failed refresh, and say so", async () => {
    setProbe({
      isError: true,
      error: FAILURE,
      dataUpdatedAt: Date.now() - 180_000,
      errorUpdatedAt: Date.now(),
    });
    await openKey();
    expect(
      screen.getByTestId("digital-twin-status-key-held")
    ).toHaveTextContent(
      "The latest live reading failed (the service reported an error), so the counts of parts read live are from the last answer, not a current reading."
    );
    expect(count("blind")).toHaveTextContent(/^1 part$/);
    expect(count("partial")).toHaveTextContent(/^2 parts$/);
    expect(
      screen.getByRole("dialog").querySelector("[data-provenance]")
    ).toHaveTextContent(/3\s?m/);
  });

  it("do not say how many parts lack a live reading before the list of them is read", async () => {
    state.catalog = undefined;
    await openKey();
    expect(count("not-served")).toHaveTextContent(/^UNKNOWN$/);
    expect(
      count("not-served").querySelector("[title]")?.getAttribute("title")
    ).toContain("the list of live readings has not been read");
    // In the open too: a title alone is out of reach by keyboard or touch.
    expect(
      screen.getByTestId("digital-twin-status-key-not-served")
    ).toHaveTextContent(
      "Count UNKNOWN: the list of live readings has not been read."
    );
  });
});
