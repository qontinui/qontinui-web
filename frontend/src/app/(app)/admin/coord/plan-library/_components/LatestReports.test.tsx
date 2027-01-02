/** The newest regular reports: what the rows say, and what they say when not. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const get = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: { get: (...a: unknown[]) => get(...a), patch: vi.fn() },
}));
vi.mock("./ArtifactDetailPanel", () => ({
  ArtifactDetailPanel: ({
    artifactId,
    correctKind,
  }: {
    artifactId: string;
    correctKind: (id: string, kind: string) => Promise<boolean>;
  }) => {
    const [count, setCount] = useState(0);
    return (
      <div data-testid="stub-panel">
        {artifactId}
        <button onClick={() => void correctKind(artifactId, "handoff")}>
          correct
        </button>
        <button onClick={() => setCount(count + 1)}>held {count}</button>
      </div>
    );
  },
}));

import { useLatestReports } from "../_hooks/useLatestReports";
import { LatestReports as Section } from "./LatestReports";
import { describeReports } from "./regularReports";

function LatestReports() {
  return <Section reports={useLatestReports()} />;
}

const DIGEST = "operator-return-digest-latest";
const DAILY = "outcome-review-today";
const hoursAgo = (h: number) =>
  new Date(Date.now() - h * 3_600_000).toISOString();

function row(id: string, slug: string, over: Record<string, unknown> = {}) {
  return {
    id,
    slug,
    title: slug,
    kind: "investigation_report",
    source_repo: `folder-${id}`,
    content_sha256: `sha-${id}`,
    created_at: hoursAgo(500),
    updated_at: hoursAgo(2),
    ...over,
  };
}

const WRITTEN: Record<string, string> = {
  digest:
    "# Return digest — 2026-12-30\n- **Waiting on you:** 81 decisions, [46 acts](#a).\n",
  daily: "# Outcomes 2027-01-01: 0 wrong · 310 cannot confirm\nNothing here.\n",
};

let BODIES: Record<string, string>;
let DETAIL: Record<string, unknown>;

type Answer = unknown | Error;
let bySlug: Record<string, Answer>;
let byFolder: Record<string, Answer>;

beforeEach(() => {
  localStorage.clear();
  BODIES = { ...WRITTEN };
  DETAIL = {};
  bySlug = {
    [DIGEST]: { items: [row("digest", DIGEST)] },
    [DAILY]: { items: [row("daily", DAILY)] },
  };
  byFolder = {};
  get.mockReset();
  get.mockImplementation(async (url: string) => {
    const [path, query] = url.split("?");
    const qs = new URLSearchParams(query);
    const answer =
      query === undefined
        ? { body: BODIES[path!.split("/").pop()!], ...DETAIL }
        : qs.has("slug")
          ? bySlug[qs.get("slug")!]
          : byFolder[qs.get("repo")!];
    if (answer instanceof Error) throw answer;
    return answer;
  });
});
afterEach(() => vi.restoreAllMocks());

const digestRow = () => screen.findByTestId(`latest-report-${DIGEST}`);

describe("a report's row", () => {
  it("says what waits, the day it is about, and that it is new", async () => {
    render(<LatestReports />);
    const digest = await digestRow();
    await waitFor(() =>
      expect(digest).toHaveTextContent("Waiting on you: 81 decisions, 46 acts.")
    );
    expect(digest).toHaveTextContent("2026-12-30");
    expect(digest).toHaveTextContent("New");
    expect(digest).not.toHaveTextContent("Late");
    const daily = screen.getByTestId(`latest-report-${DAILY}`);
    expect(daily).toHaveTextContent("0 wrong · 310 cannot confirm");
    expect(daily).toHaveTextContent("2027-01-01");
  });

  it("opens the document, and is not new after that", async () => {
    const first = render(<LatestReports />);
    fireEvent.click((await digestRow()).querySelector("button")!);
    expect(screen.getByTestId("stub-panel")).toHaveTextContent("digest");
    first.unmount();
    render(<LatestReports />);
    expect(await digestRow()).not.toHaveTextContent("New");
  });

  it.each([
    ["gone from the reports", { items: [] }],
    ["not read", new Error("504")],
  ])("keeps the open document open when it is then %s", async (_, answer) => {
    render(<LatestReports />);
    fireEvent.click((await digestRow()).querySelector("button")!);
    fireEvent.click(screen.getByText("held 0"));
    const before = get.mock.calls.length;
    bySlug[DIGEST] = answer;
    fireEvent.click(screen.getByText("correct"));
    await waitFor(() =>
      expect(get.mock.calls.length).toBeGreaterThanOrEqual(before + 3)
    );
    expect(screen.getByText("held 1")).toBeInTheDocument();
  });

  it("says when the next one did not come", async () => {
    bySlug[DAILY] = {
      items: [row("daily", DAILY, { updated_at: hoursAgo(40) })],
    };
    render(<LatestReports />);
    expect(
      await screen.findByTestId(`latest-report-${DAILY}`)
    ).toHaveTextContent("Late: due every day");
    expect(await digestRow()).not.toHaveTextContent("Late");
  });

  it("stays late when somebody only confirmed its type", async () => {
    DETAIL = {
      current_version: 2,
      versions: [
        { version_number: 1, created_at: hoursAgo(900) },
        { version_number: 2, created_at: hoursAgo(400) },
      ],
    };
    render(<LatestReports />);
    await waitFor(async () =>
      expect(await digestRow()).toHaveTextContent("Late")
    );
  });

  it("repeats the writer's own warning before the count", async () => {
    BODIES.digest = `INCOMPLETE: gates unread\n${BODIES.digest}`;
    render(<LatestReports />);
    const digest = await digestRow();
    await waitFor(() =>
      expect(digest).toHaveTextContent("INCOMPLETE: gates unread")
    );
  });
});

describe("no report is not one answer", () => {
  it("is silent for a tenant that has neither", async () => {
    bySlug = { [DIGEST]: { items: [] }, [DAILY]: { items: [] } };
    render(<LatestReports />);
    await waitFor(() =>
      expect(screen.queryByTestId("latest-reports")).toBeNull()
    );
  });

  it("names the one that is missing beside the one that is there", async () => {
    bySlug[DIGEST] = { items: [] };
    render(<LatestReports />);
    expect(await screen.findByTestId("latest-report-none")).toHaveTextContent(
      "None found in the library"
    );
  });

  it.each([new Error("504"), {}])("says a read failed: %s", async (answer) => {
    bySlug[DIGEST] = answer;
    render(<LatestReports />);
    expect(await screen.findByTestId("latest-report-failed")).toHaveTextContent(
      "could not be read"
    );
    bySlug[DIGEST] = { items: [row("digest", DIGEST)] };
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await digestRow()).toBeInTheDocument();
  });
});

describe("earlier ones", () => {
  it("lists the dated copies, without the newest again or its neighbours", async () => {
    byFolder["folder-digest"] = {
      truncated: false,
      items: [
        row("a", "operator-return-digest-2026-12-30", {
          content_sha256: "sha-digest",
        }),
        row("b", "operator-return-digest-2026-12-16"),
        row("c", "operator-return-digest-2026-12-23"),
        row("d", "review-of-a-digest"),
      ],
    };
    render(<LatestReports />);
    await digestRow();
    fireEvent.click(
      screen.getByRole("button", { name: "Weekly return digest" })
    );
    const list = await screen.findByTestId("earlier-reports");
    await waitFor(() => expect(list).toHaveTextContent("2026-12-23"));
    expect(
      [...list.querySelectorAll("[data-console-row]")].map(
        (r) => /\d{4}-\d{2}-\d{2}/.exec(r.textContent ?? "")?.[0]
      )
    ).toEqual(["2026-12-23", "2026-12-16"]);
  });

  it("says when they could not be read", async () => {
    byFolder["folder-digest"] = new Error("504");
    render(<LatestReports />);
    await digestRow();
    fireEvent.click(
      screen.getByRole("button", { name: "Weekly return digest" })
    );
    expect(
      await screen.findByText(/earlier ones could not be read/)
    ).toBeInTheDocument();
  });
});

describe("the line on top", () => {
  const found = (h: number, body: string | null | undefined = "text") =>
    ({
      state: "found",
      artifact: { updated_at: hoursAgo(h) },
      body,
    }) as const;
  const unread = { ...found(2), body: undefined };
  const line = (...readings: Parameters<typeof describeReports>[0]) =>
    describeReports(readings, Date.now());

  it("is green only when both are there and on time", () => {
    expect(line(found(2), found(2)).level).toBe("green");
    expect(line(found(2), { state: "none" })).toEqual({
      level: "neutral",
      headline: expect.stringContaining("Not in the library: "),
    });
    expect(line(found(2), { state: "pending" }).level).toBe("neutral");
  });

  it("claims no day before the text that has it is read", () => {
    expect(line(found(2), found(2, null)).level).toBe("neutral");
    expect(line(found(2), unread)).toEqual({
      level: "amber",
      headline: expect.stringMatching(/^Not known whether it is on time: /),
    });
  });

  it("names the one that is late or was not read", () => {
    expect(line(found(2), found(40))).toEqual({
      level: "amber",
      headline: expect.stringMatching(/^Late: /),
    });
    expect(line({ state: "failed" }, found(2)).headline).toMatch(
      /^Could not be read: /
    );
  });
});
