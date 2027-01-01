/**
 * The control a landed change's row carries in its expanded detail on
 * `/admin/coord/lands` (`lands.operator.5`, `lands.operator.6`): who sees it, on
 * which rows, exactly what it sends, and what it says came back.
 *
 * Rendered through the page, over a stubbed `httpClient.fetch`, so the request
 * asserted is the one the page's typed client builds.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { viewer, post, landsRead } = vi.hoisted(() => ({
  viewer: {
    user: {} as Record<string, unknown> | null,
    roles: ["admin"] as string[] | undefined,
    tenantId: "tenant-a",
  },
  post: vi.fn(),
  landsRead: vi.fn(),
}));

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: (url: string, options: RequestInit = {}) => {
      if (options.method === "POST") return post(url, options);
      const body = url.includes("/lands?") ? landsRead() : {};
      return Promise.resolve(new Response(JSON.stringify(body)));
    },
  },
}));
vi.mock("@/components/operations/useTenantDefaultRepo", () => ({
  useTenantDefaultRepo: () => ({ defaultRepo: null, loading: false }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: viewer.user }),
}));
vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({
    tenants: [{ id: viewer.tenantId, roles: viewer.roles }],
    activeTenantId: viewer.tenantId,
  }),
}));

import CoordLandsPage from "./page";

const REPO = "qontinui/qontinui-web";

function land(
  extra: Record<string, unknown> = {},
  signature: Record<string, unknown> = {}
) {
  return {
    signature: {
      id: "sig-1",
      action: "land",
      repo: REPO,
      pr_number: 412,
      branch: "main",
      from_sha: "a".repeat(40),
      to_sha: "b".repeat(40),
      created_at: "2027-01-01T10:00:00Z",
      ...signature,
    },
    verification: null,
    landed: true,
    ...extra,
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

const recorded = () =>
  json(200, {
    recorded: true,
    repo: REPO,
    pr_number: 412,
    head_sha: "c".repeat(40),
    landed_sha: "b".repeat(40),
  });

/** A request the test answers when it chooses to. */
function heldOpen() {
  let answer!: (r: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { pending, answer };
}

async function openRow(row: unknown = land()) {
  landsRead.mockReturnValue({ lands: [row] });
  render(<CoordLandsPage />);
  toggleRow(await screen.findByTestId("coord-land-card"));
}

function toggleRow(card = screen.getByTestId("coord-land-card")) {
  fireEvent.click(card.querySelector("button[data-console-row]")!);
}

const control = () => screen.queryByTestId("coord-land-outcome");
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const message = () => screen.getByTestId("coord-land-outcome-message");
const sentBodies = () =>
  post.mock.calls.map(([, options]) => JSON.parse(options.body));

beforeEach(() => {
  post.mockReset();
  post.mockImplementation(async () => recorded());
  landsRead.mockReset();
  viewer.user = { is_superuser: false, coord_is_admin: true };
  viewer.roles = ["admin"];
  viewer.tenantId = "tenant-a";
});

describe("where the control is offered", () => {
  it("offers both answers and the note in a landed row's expanded detail only", async () => {
    landsRead.mockReturnValue({ lands: [land()] });
    render(<CoordLandsPage />);
    const card = await screen.findByTestId("coord-land-card");
    expect(control()).toBeNull();

    toggleRow(card);

    const failed = screen.getByRole("button", { name: "This did not work" });
    expect(screen.getByRole("button", { name: "This works" })).toBeVisible();
    expect(failed).toHaveAccessibleDescription(
      "A report is kept with your account, starts nothing by itself, and is not shown on this page."
    );
    expect(message()).toBeEmptyDOMElement();
    expect(post).not.toHaveBeenCalled();
  });

  const withoutLanded = land();
  delete (withoutLanded as { landed?: boolean }).landed;
  it.each([
    ["a push with no PR number", land({}, { action: "push", pr_number: null })],
    ["a row whose `landed` is null", land({ landed: null })],
    ["a row whose `landed` is false", land({ landed: false })],
    ["a row with no `landed` at all", withoutLanded],
  ])("offers nothing on %s", async (_name, row) => {
    await openRow(row);
    // The detail did open, so the absence below is the control's own.
    expect(screen.getByText(/signature id: sig-1/)).toBeVisible();
    expect(control()).toBeNull();
  });

  it("offers nothing to a member who is not an operator of this project", async () => {
    // An administrator of some OTHER project: `coord_is_admin` is a union.
    viewer.roles = ["operator"];
    await openRow();
    expect(screen.getByText(/signature id: sig-1/)).toBeVisible();
    expect(control()).toBeNull();
  });

  it("shows no trace of a stored report, even if a row carried one", async () => {
    await openRow(land({ outcome: "failed", outcomes: 3 }));
    expect(message()).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: "This works" })).toBeVisible();
  });
});

describe("what it sends", () => {
  it.each([
    ["This did not work", "failed"],
    ["This works", "held"],
  ])("sends %s as `%s`, and nothing else", async (label, outcome) => {
    await openRow();
    press(label);

    await waitFor(() =>
      expect(message()).toHaveTextContent(`Recorded: you said “${label}”.`)
    );
    expect(post).toHaveBeenCalledTimes(1);
    const [url, options] = post.mock.calls[0]!;
    expect(url).toBe("/api/v1/operations/lands/outcome");
    // `toEqual` on the parsed body: a `sha` would fail it.
    expect(JSON.parse(options.body)).toEqual({
      repo: REPO,
      pr_number: 412,
      outcome,
    });
    expect(options.maxRetries).toBe(0);
    expect(options.headers).toEqual({
      "X-Qontinui-Active-Tenant": "tenant-a",
    });
  });

  it("sends once however often it is pressed before the answer", async () => {
    const { pending, answer } = heldOpen();
    post.mockReturnValue(pending);
    await openRow();

    // Two presses in one tick, before React can render the first.
    const button = screen.getByRole("button", { name: "This did not work" });
    act(() => {
      button.click();
      button.click();
    });
    expect(message()).toHaveTextContent("Sending your report…");
    press("This works");
    // Collapsing the row forgets nothing.
    toggleRow();
    toggleRow();
    press("This did not work");
    expect(post).toHaveBeenCalledTimes(1);

    await act(async () => answer(recorded()));
    expect(message()).toHaveTextContent("Recorded: you said");
  });

  it("keeps a report with the project it was made in", async () => {
    await openRow();
    press("This did not work");
    await screen.findByRole("button", { name: "Undo" });

    viewer.tenantId = "tenant-b";
    toggleRow();
    toggleRow();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(message()).toBeEmptyDOMElement();
  });
});

describe("taking it back", () => {
  it("sends `withdrawn`, says so, and offers the answers again", async () => {
    await openRow();
    press("This did not work");
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(screen.queryByRole("button", { name: "This works" })).toBeNull();
    fireEvent.click(undo);

    await waitFor(() =>
      expect(message()).toHaveTextContent(
        "Recorded: your report is taken back."
      )
    );
    expect(sentBodies()[1]).toEqual({
      repo: REPO,
      pr_number: 412,
      outcome: "withdrawn",
    });
    expect(screen.getByRole("button", { name: "This works" })).toBeVisible();
  });

  it("is still offered after the row was collapsed and opened again", async () => {
    await openRow();
    press("This works");
    await screen.findByRole("button", { name: "Undo" });
    toggleRow();
    expect(control()).toBeNull();
    toggleRow();
    expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();
  });

  it("says the report still stands when the undo fails, and lets it be tried again", async () => {
    await openRow();
    press("This did not work");
    await screen.findByRole("button", { name: "Undo" });
    post.mockImplementation(async () =>
      json(403, { error: "reporter_unproven", message: "nope" })
    );
    press("Undo");

    await waitFor(() =>
      expect(message()).toHaveTextContent(
        "Undo not recorded. Your earlier report still stands: “This did not work”."
      )
    );
    // It keeps saying so after a second failure.
    press("Try undo again");
    await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
    await screen.findByRole("button", { name: "Try undo again" });
    expect(message()).toHaveTextContent("Your earlier report still stands");

    post.mockImplementation(async () => recorded());
    press("Try undo again");
    await waitFor(() =>
      expect(message()).toHaveTextContent("your report is taken back")
    );
    expect(sentBodies().map((b) => b.outcome)).toEqual([
      "failed",
      "withdrawn",
      "withdrawn",
      "withdrawn",
    ]);
  });
});

describe("a send that was not recorded", () => {
  const refusal = (status: number, error: string) => async () =>
    json(status, { error, message: "nothing was recorded" });

  it.each([
    [400, "unknown_body_field", "did not accept the report"],
    [403, "reporter_unproven", "may not report on this project"],
    [404, "no_landed_change", "no landed change with this number"],
    [404, "not_found", "does not take these reports yet"],
    [409, "landed_commit_unproven", "not confirmed yet"],
    [422, "invalid_request", "did not accept the report"],
  ])("says so plainly on a %i %s", async (status, error, why) => {
    post.mockImplementation(refusal(status, error));
    await openRow();
    press("This did not work");
    await waitFor(() => expect(message()).toHaveTextContent(/^Not recorded\./));
    expect(message()).toHaveTextContent(why);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it.each([
    ["coord is unavailable", refusal(503, "outcome_store_unavailable")],
    ["the answer is lost", refusal(504, "answer_lost")],
    [
      "the network fails",
      () => Promise.reject(new TypeError("Failed to fetch")),
    ],
    ["a 200 confirms nothing", async () => json(200, {})],
    ["a 200 is not JSON", async () => new Response("<html>", { status: 200 })],
  ])("says what it cannot know when %s", async (_name, answer) => {
    post.mockImplementation(answer);
    await openRow();
    press("This works");
    await waitFor(() =>
      expect(message()).toHaveTextContent(
        "Not recorded, as far as this page can tell."
      )
    );
    expect(message()).toHaveTextContent("Sending it again is safe");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("sends the same answer again on `Try again`", async () => {
    post.mockImplementationOnce(refusal(503, "outcome_store_unavailable"));
    await openRow();
    press("This works");
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(message()).toHaveTextContent("Recorded: you said “This works”.")
    );
    expect(sentBodies().map((b) => b.outcome)).toEqual(["held", "held"]);
  });
});

describe("keyboard and screen reader", () => {
  it("names the group and announces the result through one standing live region", async () => {
    await openRow();
    expect(screen.getByRole("group", { name: "Your report on #412" })).toBe(
      control()
    );
    const region = message();
    expect(region).toHaveAttribute("role", "status");
    press("This works");
    await screen.findByRole("button", { name: "Undo" });
    expect(message()).toBe(region);
  });

  it("keeps the keyboard at the control when the pressed button goes away", async () => {
    await openRow();
    const pressed = screen.getByRole("button", { name: "This works" });
    pressed.focus();
    fireEvent.click(pressed);
    await screen.findByRole("button", { name: "Undo" });
    expect(control()).toHaveFocus();
  });
});
