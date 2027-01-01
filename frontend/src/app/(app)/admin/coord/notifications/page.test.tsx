/**
 * Component test for /admin/coord/notifications.
 *
 * Plan `2026-08-05-coord-notifications-type-and-tab.md` Change 4. The
 * contracts pinned here are the ones the plan calls out as previously broken
 * or previously silent:
 *
 *  - counts come from the server's `total` / `unread_count` SCALARS, never
 *    from the returned page length (Acceptance 4's collision with Change 3)
 *  - the default view renders NO UUID; the id appears only once a row is
 *    expanded (Acceptance 3)
 *  - "Load more" walks `next_cursor` and appends without duplicating
 *    (Acceptance 2's paging, as far as a component test can observe it)
 *  - mark-read sends the documented body shape, per-row and mark-all
 *  - coord's `503 schema_migration_pending` degrades quietly, because the
 *    coord PR lands AFTER this one by design
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const httpGet = vi.fn();
const httpPost = vi.fn();
// The confirm dialog's `DestructiveButton` refuses untrusted clicks, and jsdom
// cannot produce a trusted one. The gate itself is pinned in
// `components/ui/destructive-button.test.tsx`.
vi.mock("@/components/ui/destructive-button", () => ({
  isSyntheticClick: () => false,
  DestructiveButton: (props: Record<string, unknown>) => (
    <button type="button" {...props} />
  ),
}));

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    // The page reads and marks through `lib/api/operations/notifications.ts`,
    // which calls `httpClient.fetch`; route it to the `httpGet` / `httpPost`
    // stubs by method — the POST with its parsed body — passing the remaining
    // options through, so the `(url, body, options)` assertions hold. A
    // rejection passes through as before.
    fetch: async (
      url: string,
      init: {
        method?: string;
        body?: string;
        idempotent?: boolean;
        [key: string]: unknown;
      } = {}
    ) => {
      const { method, body, idempotent: _idempotent, ...options } = init;
      const answer =
        method === "POST"
          ? await httpPost(url, JSON.parse(body ?? "null"), options)
          : await httpGet(url, options);
      return new Response(JSON.stringify(answer ?? null));
    },
  },
}));

import CoordNotificationsPage from "./page";

const UUID_A = "c79a07d5-7e40-49b4-87fa-554c749f9644";
const UUID_B = "0f4d1a2b-6c8e-4f10-9a33-2b7c5d8e1f90";

function notification(over: Record<string, unknown> = {}) {
  return {
    notification_id: UUID_A,
    kind: "policy_change",
    summary: "Policy `escalation-bar` was edited",
    detail: { document: "escalation-bar", version: 5 },
    repo: "qontinui/qontinui-web",
    pr_number: 742,
    actor: "merge-train-steward",
    occurred_at: new Date().toISOString(),
    read_at: null,
    ...over,
  };
}

/** Mark-all asks first: open the question, then answer it. */
async function markAll(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("coord-notifications-mark-all-read"));
  await user.click(
    within(
      await screen.findByTestId("coord-notifications-mark-all-confirm")
    ).getByRole("button", { name: /^Mark/ })
  );
}

/** Pick one entry of the filter list. */
async function pickFilter(
  user: ReturnType<typeof userEvent.setup>,
  name: string
) {
  await user.click(screen.getByTestId("coord-notifications-kind-select"));
  await user.click(await screen.findByRole("option", { name }));
}

/** Answer the question the routine section's button asks. */
async function confirmRoutine(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByTestId(
    "coord-notifications-mark-all-confirm"
  );
  await user.click(within(dialog).getByRole("button", { name: /^Mark \d/ }));
}

describe("CoordNotificationsPage", () => {
  beforeEach(() => {
    httpGet.mockReset();
    httpPost.mockReset();
    // The page reads `?ref=` from `window.location` once on mount, and the
    // `?ref=` block below sets it. Reset here rather than there so the URL is
    // known-clean for EVERY test in the file, not just the ones that follow a
    // block that remembered to clean up after itself.
    window.history.replaceState({}, "", "/");
  });

  it("reads total and unread_count from the envelope, not the page length", async () => {
    // Two rows on the page; 900 in the corpus, 137 unread. A count derived
    // from `notifications.length` would report 2 — the defect this plan
    // exists to prevent.
    httpGet.mockResolvedValue({
      notifications: [
        notification(),
        notification({ notification_id: UUID_B, summary: "PR #742 landed" }),
      ],
      next_cursor: null,
      total: 900,
      unread_count: 137,
    });
    render(<CoordNotificationsPage />);

    // While only unread rows are asked for, `total` counts those: not shown.
    expect(screen.queryByTestId("coord-notifications-total")).toBeNull();
    await userEvent
      .setup()
      .click(screen.getByTestId("coord-notifications-unread-only"));

    // `waitFor` on the CONTENT: both badges are rendered unconditionally and
    // read `– unread` / `– total` until the head read lands, so `findBy`
    // resolves immediately and a chained assertion races the read.
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-unread-count")
      ).toHaveTextContent("137 unread")
    );
    expect(screen.getByTestId("coord-notifications-total")).toHaveTextContent(
      "900 total"
    );
    expect(await screen.findAllByTestId("coord-notification-row")).toHaveLength(
      2
    );
  });

  it("requests a bounded page and forwards the filters coord honours", async () => {
    httpGet.mockResolvedValue({ notifications: [], total: 0, unread_count: 0 });
    render(<CoordNotificationsPage />);

    await waitFor(() => expect(httpGet).toHaveBeenCalled());
    const url = String(httpGet.mock.calls[0][0]);
    expect(url).toContain("/api/v1/operations/notifications?");
    expect(url).toContain("limit=200");
    // The page opens on what has not been seen.
    expect(url).toContain("unread_only=true");
  });

  it("renders no UUID in the default view, and the id only once expanded", async () => {
    httpGet.mockResolvedValue({
      notifications: [notification()],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    const page = await screen.findByTestId("coord-notifications-page");
    // Acceptance 3, asserted over the WHOLE default view rather than one field.
    expect(page.textContent ?? "").not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    );
    // ...and it still says what happened.
    expect(screen.getByTestId("coord-notification-summary")).toHaveTextContent(
      "Policy `escalation-bar` was edited"
    );

    await user.click(screen.getByTestId("coord-notification-summary"));
    const detail = await screen.findByTestId("coord-notification-detail");
    expect(detail).toHaveTextContent(UUID_A);
    expect(detail).toHaveTextContent("escalation-bar");
    expect(detail).toHaveTextContent("by merge-train-steward");
  });

  it("collapsing unmounts the detail panel", async () => {
    httpGet.mockResolvedValue({
      notifications: [notification()],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    const summary = await screen.findByTestId("coord-notification-summary");
    await user.click(summary);
    expect(
      await screen.findByTestId("coord-notification-detail")
    ).toBeInTheDocument();
    await user.click(summary);
    await waitFor(() =>
      expect(
        screen.queryByTestId("coord-notification-detail")
      ).not.toBeInTheDocument()
    );
  });

  it("walks next_cursor on Load more and appends without duplicating", async () => {
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: "cursor-1",
        total: 2,
        unread_count: 2,
      })
      .mockResolvedValueOnce({
        notifications: [
          notification({ notification_id: UUID_B, summary: "PR #742 landed" }),
        ],
        next_cursor: null,
        total: 2,
        unread_count: 2,
      });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    const more = await screen.findByTestId("coord-notifications-load-more");
    await user.click(more);

    await waitFor(() =>
      expect(screen.getAllByTestId("coord-notification-row")).toHaveLength(2)
    );
    expect(String(httpGet.mock.calls[1][0])).toContain("cursor=cursor-1");
    // The walk is over — no cursor, no button.
    await waitFor(() =>
      expect(
        screen.queryByTestId("coord-notifications-load-more")
      ).not.toBeInTheDocument()
    );
  });

  it("marks a single row read with the documented body shape", async () => {
    httpGet.mockResolvedValue({
      notifications: [notification()],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    httpPost.mockResolvedValue({ marked: 1, unread_count: 0 });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await user.click(await screen.findByTestId("coord-notification-mark-read"));

    await waitFor(() =>
      expect(httpPost).toHaveBeenCalledWith(
        "/api/v1/operations/notifications/mark-read",
        { notification_ids: [UUID_A] },
        // `mark-read` is a POST behind a user-clicked button, so it takes
        // NOTIFICATIONS_MARK_READ_OPTIONS, not the GET pollers' options.
        // `429` because the method rule does not cover that arm and retrying
        // a deliberate cap would hang the button ~3 minutes; `503` because
        // the retry is already suppressed by the method rule but the WARN is
        // not, and it would fire on every click for the whole migration
        // window.
        expect.objectContaining({ noRetryStatuses: [429, 503] })
      )
    );
    // snake_case, pinned: `notificationIds` is the natural TypeScript
    // spelling and coord answers 400 for it under `deny_unknown_fields`.
    expect(Object.keys(httpPost.mock.calls[0][1] as object)).toEqual([
      "notification_ids",
    ]);
    // The row flips to read locally and the unread count follows the SERVER's
    // scalar, not a local recount.
    //
    // It used to assert the badge DISAPPEARED. Since Phase 3 Wave 5 the count
    // lives in the page's `<HealthStrip>` and is always rendered, so the
    // assertion is now on its value — which is the stronger claim anyway, and
    // the one R6 asks for: `0` means *we looked and there is nothing*, where a
    // missing element says neither. `–` remains reserved for "coord has not
    // answered".
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-unread-count")
      ).toHaveTextContent("0 unread")
    );
  });

  it("marks everything read with an EXPLICIT {all: true}", async () => {
    // Never `{notification_ids: null}`. Coord treated an absent/null selection
    // as "mark the whole tenant read", which is how a camelCase typo destroyed
    // 90 days of read state; the overload is gone and this arm is explicit.
    httpGet.mockResolvedValue({
      notifications: [notification()],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    httpPost.mockResolvedValue({ marked: 1, unread_count: 0 });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    const button = await screen.findByTestId(
      "coord-notifications-mark-all-read"
    );
    await waitFor(() =>
      expect(button).toHaveAttribute("data-mark-all-scope", "everything")
    );
    expect(button).toHaveTextContent("Mark all read");
    // One click asks; it marks nothing. There is no mark-unread in the API.
    await user.click(button);
    expect(
      await screen.findByTestId("coord-notifications-mark-all-confirm")
    ).toHaveTextContent("Mark all 1 unread as read?");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(httpPost).not.toHaveBeenCalled();
    await markAll(user);

    await waitFor(() =>
      expect(httpPost).toHaveBeenCalledWith(
        "/api/v1/operations/notifications/mark-read",
        { all: true },
        // `mark-read` is a POST behind a user-clicked button, so it takes
        // NOTIFICATIONS_MARK_READ_OPTIONS, not the GET pollers' options.
        // `429` because the method rule does not cover that arm and retrying
        // a deliberate cap would hang the button ~3 minutes; `503` because
        // the retry is already suppressed by the method rule but the WARN is
        // not, and it would fire on every click for the whole migration
        // window.
        expect.objectContaining({ noRetryStatuses: [429, 503] })
      )
    );
    // The dangerous legacy spelling must never appear on the wire.
    const body = httpPost.mock.calls[0][1] as Record<string, unknown>;
    expect(body).not.toHaveProperty("notification_ids");
    expect(Object.keys(body)).toEqual(["all"]);
  });

  it("filters to agent escalate clearances with ?via=agent_evidence", async () => {
    // Plan 2026-09-13-escalate-path-block-is-agent-clearable-on-evidence 4.3:
    // the operator reads what agents cleared (notify, not ask). The filter is
    // coord's (`detail.via`), so the page only has to ASK for it — and must
    // not send it until the operator does.
    httpGet.mockResolvedValue({ notifications: [], total: 0, unread_count: 0 });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await waitFor(() => expect(httpGet).toHaveBeenCalled());
    expect(String(httpGet.mock.calls[0][0])).not.toContain("via=");

    httpGet.mockClear();
    await pickFilter(user, "Review holds agents released");
    await waitFor(() => expect(httpGet).toHaveBeenCalled());
    expect(String(httpGet.mock.calls[0][0])).toContain("via=agent_evidence");
  });

  it("scopes mark-all to the LOADED rows once a filter is active", async () => {
    // The trap: an operator filters, sees 4 rows, clicks a button labelled
    // "Mark all read" and irreversibly marks the several hundred unread events
    // they cannot see. Under any filter the request carries explicit ids.
    httpGet.mockResolvedValue({
      notifications: [
        notification(),
        notification({ notification_id: UUID_B, summary: "PR #742 landed" }),
      ],
      next_cursor: null,
      total: 900,
      unread_count: 137,
    });
    httpPost.mockResolvedValue({ marked: 2, unread_count: 135 });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await screen.findAllByTestId("coord-notification-row");
    // `unread only` is on and is not such a filter: it hides no unread row.
    expect(
      screen.getByTestId("coord-notifications-mark-all-read")
    ).toHaveAttribute("data-mark-all-scope", "everything");
    await pickFilter(user, "Policy change");

    const button = await screen.findByTestId(
      "coord-notifications-mark-all-read"
    );
    // The label states the scope BEFORE the click, not the toast after it.
    await waitFor(() =>
      expect(button).toHaveAttribute("data-mark-all-scope", "loaded")
    );
    expect(button).toHaveTextContent("Mark 2 shown read");
    await markAll(user);

    await waitFor(() =>
      expect(httpPost).toHaveBeenCalledWith(
        "/api/v1/operations/notifications/mark-read",
        { notification_ids: [UUID_A, UUID_B] },
        // `mark-read` is a POST behind a user-clicked button, so it takes
        // NOTIFICATIONS_MARK_READ_OPTIONS, not the GET pollers' options.
        // `429` because the method rule does not cover that arm and retrying
        // a deliberate cap would hang the button ~3 minutes; `503` because
        // the retry is already suppressed by the method rule but the WARN is
        // not, and it would fire on every click for the whole migration
        // window.
        expect.objectContaining({ noRetryStatuses: [429, 503] })
      )
    );
    for (const call of httpPost.mock.calls) {
      expect(call[1]).not.toHaveProperty("all");
    }
  });

  it("surfaces a rejected body as a real error, never as migration-pending", async () => {
    httpGet.mockResolvedValue({
      notifications: [notification()],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    httpPost.mockRejectedValue(
      new Error(
        "POST /api/v1/operations/notifications/mark-read failed: 400 - " +
          "Send `notification_ids: [...]` or `all: true`."
      )
    );
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await user.click(await screen.findByTestId("coord-notification-mark-read"));

    expect(await screen.findByText(/client\/contract bug/)).toBeInTheDocument();
    // A 400 is not "coord has not deployed yet" — swallowing it there would
    // leave a button that silently does nothing forever.
    expect(
      screen.queryByTestId("coord-notifications-pending")
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("coord-notification-row")).toBeInTheDocument();
  });

  it("degrades quietly while the coord migration is pending", async () => {
    httpGet.mockRejectedValue(
      new Error(
        'GET /api/v1/operations/notifications failed: 503 - {"error":"schema_migration_pending"}'
      )
    );
    render(<CoordNotificationsPage />);

    expect(
      await screen.findByTestId("coord-notifications-pending")
    ).toHaveTextContent("not available yet");
    // Explicitly NOT an error surface — the coord PR lands after this one.
    expect(screen.queryByText(/Failed to load/)).not.toBeInTheDocument();
  });

  it("marks the counts STALE when a poll fails after a good first load", async () => {
    // The state a 10s poller spends most of its bad time in, and the one the
    // strip used to get wrong: `failed` was `error !== null && !loaded`, so a
    // good first load followed by failing polls kept a GREEN "137 unread
    // events" directly above the page's own "Failed to load…" line. The
    // numbers are real; what they are not is current.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
        unread_count: 137,
      })
      .mockRejectedValue(
        new Error("GET /api/v1/operations/notifications failed: 500 - boom")
      );
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    // The good load.
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-unread-count")
      ).toHaveTextContent("137 unread")
    );
    expect(screen.getByTestId("coord-notifications-health")).toHaveAttribute(
      "data-health-level",
      "green"
    );

    // Now a failing read. Driven through Refresh rather than the 10s poller:
    // it is the same `fetchHead(false)` call, without making the test depend
    // on fake timers.
    await user.click(screen.getByTestId("coord-notifications-refresh"));
    await waitFor(() =>
      expect(screen.getByTestId("coord-notifications-health")).toHaveAttribute(
        "data-health-level",
        "amber"
      )
    );
    expect(screen.getByTestId("coord-notifications-health")).toHaveTextContent(
      /stopped updating/
    );
    // …while still showing the real numbers it holds, and the rows it loaded.
    expect(
      screen.getByTestId("coord-notifications-unread-count")
    ).toHaveTextContent("137 unread");
    expect(screen.getByTestId("coord-notification-row")).toBeInTheDocument();
  });

  it("a failed MARK-READ does not make the counts look stale", async () => {
    // `error` is one line shared with mark-read, which is why the strip cannot
    // read it. A rejected POST says nothing about whether the feed is fresh,
    // and painting the counts stale for it would train the amber away.
    httpGet.mockResolvedValue({
      notifications: [notification()],
      next_cursor: null,
      total: 900,
      unread_count: 137,
    });
    httpPost.mockRejectedValue(new Error("mark-read failed: 500 - boom"));
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await user.click(await screen.findByTestId("coord-notification-mark-read"));
    expect(await screen.findByText(/Could not mark read/)).toBeInTheDocument();
    expect(screen.getByTestId("coord-notifications-health")).toHaveAttribute(
      "data-health-level",
      "green"
    );
  });

  it("still reports a genuine failure as an error", async () => {
    httpGet.mockRejectedValue(
      new Error("GET /api/v1/operations/notifications failed: 500 - boom")
    );
    render(<CoordNotificationsPage />);

    expect(await screen.findByText(/Failed to load/)).toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-notifications-pending")
    ).not.toBeInTheDocument();
  });

  it("drops a response that lands after the filter changed", async () => {
    // Without a generation guard, the in-flight reply for filter A prepends
    // A's rows into B's list AND installs A's cursor, so the next "Load more"
    // pages through the wrong query.
    let releaseStale: ((v: unknown) => void) | null = null;
    httpGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseStale = resolve;
        })
    );
    httpGet.mockResolvedValue({
      notifications: [
        notification({ notification_id: UUID_B, summary: "FRESH row" }),
      ],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    // Switch filters while the first request is still open.
    await user.click(screen.getByTestId("coord-notifications-unread-only"));
    await screen.findByText("FRESH row");

    // Now let the stale request answer, with rows AND a cursor.
    releaseStale!({
      notifications: [notification({ summary: "STALE row" })],
      next_cursor: "STALE-CURSOR",
      total: 999,
      unread_count: 999,
    });

    await waitFor(() =>
      expect(screen.getAllByTestId("coord-notification-row")).toHaveLength(1)
    );
    expect(screen.queryByText("STALE row")).not.toBeInTheDocument();
    // The stale cursor must not become the page's paging state.
    expect(
      screen.queryByTestId("coord-notifications-load-more")
    ).not.toBeInTheDocument();
    // Nor may its scalars overwrite the current query's.
    expect(screen.getByTestId("coord-notifications-total")).toHaveTextContent(
      "1 total"
    );
  });

  it("ends the page walk on an empty page even if a cursor comes back", async () => {
    // A fully-deduped page would otherwise leave an enabled button that does
    // nothing when clicked.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: "cursor-1",
        total: 1,
        unread_count: 1,
      })
      .mockResolvedValueOnce({
        notifications: [],
        next_cursor: "cursor-2",
        total: 1,
        unread_count: 1,
      });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await user.click(
      await screen.findByTestId("coord-notifications-load-more")
    );

    await waitFor(() =>
      expect(
        screen.queryByTestId("coord-notifications-load-more")
      ).not.toBeInTheDocument()
    );
  });

  it("renders the device id and a readable time in the expanded panel", async () => {
    const DEVICE = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
    httpGet.mockResolvedValue({
      notifications: [
        notification({ device_id: DEVICE, occurred_at: null, detail: null }),
      ],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    // A notification is an event that by definition HAPPENED, so a missing
    // timestamp is UNKNOWN — never "never" (which also disagreed with the
    // tooltip on the same element).
    const time = await screen.findByTestId("row-time");
    expect(time).toHaveTextContent("time unknown");
    expect(time).toHaveAttribute("title", "time unknown");

    await user.click(screen.getByTestId("coord-notification-summary"));
    const detail = await screen.findByTestId("coord-notification-detail");
    // device_id is a first-class column precisely so it can surface HERE.
    expect(
      screen.getByTestId("coord-notification-device-id")
    ).toHaveTextContent(DEVICE);
    // The principal id is kept, not scrubbed — it is the paste target.
    expect(detail).toHaveTextContent("merge-train-steward");
  });

  it("a failed first read does not let the LIST claim there is nothing", async () => {
    // The half of R6 the strip's own fix left behind. `loading` is cleared in a
    // `finally`, so a first read that throws settles with `rows === []` and
    // `RecordList`'s `loaded` prop true — which renders the `empty` node. The
    // page therefore said "Could not read the feed" in the strip and, two
    // elements below, "No notifications matching filters.": the fabricated
    // absence the strip was just fixed to stop making, still being made in
    // words.
    httpGet.mockRejectedValue(
      new Error("GET /api/v1/operations/notifications failed: 500 - boom")
    );
    render(<CoordNotificationsPage />);

    expect(
      await screen.findByTestId("coord-notifications-unknown")
    ).toHaveTextContent(/unknown, not none/);
    expect(
      screen.queryByText("No notifications matching filters.")
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Nothing unread.")).not.toBeInTheDocument();
    // …and the strip agrees, because both now read the same predicate.
    expect(screen.getByTestId("coord-notifications-health")).toHaveTextContent(
      /Could not read the feed/
    );
  });

  it("a genuinely empty answer still says nothing matches", async () => {
    // The other direction: the unknown arm must not swallow the honest empty
    // state. coord answered, and the answer was zero rows.
    httpGet.mockResolvedValue({
      notifications: [],
      next_cursor: null,
      total: 0,
      unread_count: 0,
    });
    render(<CoordNotificationsPage />);

    expect(await screen.findByText("Nothing unread.")).toBeInTheDocument();
    expect(
      screen.queryByTestId("coord-notifications-unknown")
    ).not.toBeInTheDocument();
  });

  it("a blipped poll on an empty window does not flip the list to unknown", async () => {
    // Why the slot is keyed on `loaded` and not on `rows.length` — the reason
    // `readIsUnknown` states, asserted at the surface that would show it. coord
    // has CONFIRMED this window empty; a single failing poll must not restate
    // that as "unknown" and back again on the next tick.
    httpGet
      .mockResolvedValueOnce({
        notifications: [],
        next_cursor: null,
        total: 0,
        unread_count: 0,
      })
      .mockRejectedValue(
        new Error("GET /api/v1/operations/notifications failed: 500 - boom")
      );
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await screen.findByText("Nothing unread.");
    await user.click(screen.getByTestId("coord-notifications-refresh"));

    // The strip goes amber-stale — that IS its job — while the list holds the
    // answer coord actually gave.
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-health")
      ).toHaveTextContent(/stopped updating/)
    );
    expect(
      screen.queryByTestId("coord-notifications-unknown")
    ).not.toBeInTheDocument();
    expect(screen.getByText("Nothing unread.")).toBeInTheDocument();
  });

  it("a filter change whose read fails does not inherit the old filter's answer", async () => {
    // The state that re-opened the same bug one step over. `loaded` is
    // page-lifetime — never set back to false — so a success under "all kinds"
    // used to license "No notifications matching filters." about a DIFFERENT
    // filter that had never been read at all. `readIsUnknown`'s premise is
    // "coord has CONFIRMED this window empty"; the confirmation has to be
    // about the window being described.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
        unread_count: 137,
      })
      .mockRejectedValue(
        new Error("GET /api/v1/operations/notifications failed: 500 - boom")
      );
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);
    await screen.findByTestId("coord-notification-row");

    // Change the filter — rows are cleared, and the new query's read throws.
    await user.click(screen.getByTestId("coord-notifications-unread-only"));

    expect(
      await screen.findByTestId("coord-notifications-unknown")
    ).toBeInTheDocument();
    // Neither honest-empty sentence may appear: coord has said nothing about
    // this filter at all.
    expect(
      screen.queryByText("No notifications matching filters.")
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Nothing unread.")).not.toBeInTheDocument();
  });

  it("does not promise a stale number in front of the irreversible button", async () => {
    // The fourth consumer of the same failed poll. The strip says the count
    // stopped updating; the mark-all tooltip must not spend it as a fact,
    // because that arm marks EVERY unread row for the principal and there is
    // no mark-unread in the API.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
        unread_count: 137,
      })
      .mockRejectedValue(
        new Error("GET /api/v1/operations/notifications failed: 500 - boom")
      );
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    const button = await screen.findByTestId(
      "coord-notifications-mark-all-read"
    );
    await waitFor(() =>
      expect(button).toHaveAttribute(
        "title",
        expect.stringContaining("ALL 137 unread")
      )
    );

    await user.click(screen.getByTestId("coord-notifications-refresh"));
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-mark-all-read")
      ).not.toHaveAttribute("title", expect.stringContaining("137"))
    );
    // The warning survives; only the figure is withdrawn.
    expect(
      screen.getByTestId("coord-notifications-mark-all-read")
    ).toHaveAttribute("title", expect.stringContaining("cannot be undone"));
  });

  it("does not promise a count the strip is calling unknown", async () => {
    // The same fourth consumer, one state over. `migrationPending` after a good
    // read leaves `unread_count` standing with `readFailed` FALSE, so a guard
    // spelled `readFailed` let the tooltip say "Marks ALL 137 unread… cannot be
    // undone" while the strip beside it rendered both badges as `–`.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
        unread_count: 137,
      })
      .mockRejectedValue(
        new Error(
          'GET /api/v1/operations/notifications failed: 503 - {"error":"schema_migration_pending"}'
        )
      );
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-mark-all-read")
      ).toHaveAttribute("title", expect.stringContaining("ALL 137 unread"))
    );

    await user.click(screen.getByTestId("coord-notifications-refresh"));
    await screen.findByTestId("coord-notifications-pending");

    const button = screen.getByTestId("coord-notifications-mark-all-read");
    expect(button).not.toHaveAttribute("title", expect.stringContaining("137"));
    // The warning survives the figure, exactly as it does on the stale arm.
    expect(button).toHaveAttribute(
      "title",
      expect.stringContaining("cannot be undone")
    );
  });

  it("does not leave mark-all live when there is no table to mark", async () => {
    // The POST is a guaranteed 503 that this page swallows as the quiet
    // degrade, so the click is a silent no-op — the outcome the contract-error
    // arm exists to prevent one branch over.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
        unread_count: 137,
      })
      .mockRejectedValue(
        new Error(
          'GET /api/v1/operations/notifications failed: 503 - {"error":"schema_migration_pending"}'
        )
      );
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-mark-all-read")
      ).toBeEnabled()
    );

    await user.click(screen.getByTestId("coord-notifications-refresh"));
    await screen.findByTestId("coord-notifications-pending");

    expect(
      screen.getByTestId("coord-notifications-mark-all-read")
    ).toBeDisabled();
    // Refresh stays live — it is the recovery path, not a write.
    expect(screen.getByTestId("coord-notifications-refresh")).toBeEnabled();
    // Clicked, not merely inspected: `userEvent` does not dispatch on a
    // disabled control, so this asserts the guard actually blocks the POST
    // rather than asserting that a test which never clicks did not post.
    await user.click(screen.getByTestId("coord-notifications-mark-all-read"));
    expect(httpPost).not.toHaveBeenCalled();
  });

  it("does not grey out mark-all off a count it never got", async () => {
    // The last `?? 0` on this page, and the only one making its claim in an
    // AFFORDANCE rather than in words. A failed first read leaves
    // `unread_count` null and `rows` empty, so `(unreadCount ?? 0) > 0` read
    // the absent scalar as a zero and disabled the button — a third surface
    // answering "is anything unread?", and the only one answering it
    // confidently while the strip beside it said UNKNOWN and the list below it
    // said "unknown, not none".
    //
    // Nothing about an unreadable FEED says the STORE cannot be written, which
    // is the standard the migration-pending disable was argued to one line up.
    // `{all: true}` marks every unread row for this principal regardless of any
    // number the page holds.
    httpGet.mockRejectedValue(
      new Error("GET /api/v1/operations/notifications failed: 500 - boom")
    );
    httpPost.mockResolvedValue({ marked: 3, unread_count: 0 });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await screen.findByTestId("coord-notifications-unknown");
    const button = screen.getByTestId("coord-notifications-mark-all-read");
    expect(button).toBeEnabled();
    // No figure is promised — `readIsCurrent` is false — but the warning
    // stands, because the click really does mark everything.
    expect(button).toHaveAttribute(
      "title",
      expect.stringContaining("cannot be undone")
    );
    expect(button).not.toHaveAttribute("title", expect.stringMatching(/\d/));

    // Clicked, not merely inspected: the point is that the request goes out.
    await markAll(user);
    await waitFor(() =>
      expect(httpPost).toHaveBeenCalledWith(
        "/api/v1/operations/notifications/mark-read",
        { all: true },
        expect.anything()
      )
    );
  });

  it("still greys out mark-all when coord AFFIRMATIVELY says zero", async () => {
    // The other half of the discrimination, and the reason the fix above is a
    // weakening rather than a removal: `unread_count: 0` from a read that
    // landed IS knowledge, and a button that would do nothing should look like
    // one. A test for the enabled arm alone passes against a predicate that
    // never disables.
    httpGet.mockResolvedValue({
      notifications: [notification({ read_at: "2026-08-14T11:00:00Z" })],
      next_cursor: null,
      total: 4,
      unread_count: 0,
    });
    render(<CoordNotificationsPage />);

    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-mark-all-read")
      ).toBeDisabled()
    );
  });

  it("keeps mark-all live on a zero the feed has stopped confirming", async () => {
    // The DISCRIMINATION for the pair above, and the arm the first cut of this
    // fix missed. `applyEnvelope` RETAINS the previous scalar across a failed
    // poll, so a fresh `0` and a frozen `0` are the same value in state — and a
    // predicate reading the value alone disables the button in both. Here the
    // strip is rendering "These counts stopped updating" and saying, in words,
    // that what has arrived since is unknown; the button must not be the one
    // surface still treating that zero as knowledge.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification({ read_at: "2026-08-14T11:00:00Z" })],
        next_cursor: null,
        total: 4,
        unread_count: 0,
      })
      .mockRejectedValue(
        new Error("GET /api/v1/operations/notifications failed: 500 - boom")
      );
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    // Fresh zero: disabled, per the test above.
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-mark-all-read")
      ).toBeDisabled()
    );

    await user.click(screen.getByTestId("coord-notifications-refresh"));
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-health")
      ).toHaveTextContent("These counts stopped updating")
    );
    // Same `unreadCount === 0` in state; different answer, because the read
    // behind it is no longer current.
    expect(
      screen.getByTestId("coord-notifications-mark-all-read")
    ).toBeEnabled();
  });

  it("does not paint green over counts the feed stopped carrying", async () => {
    // The third way a scalar stops being current, and the one this page shipped
    // blind to. `applyEnvelope` retains an absent scalar (right) while
    // `setLoaded(true)` fires on any successful GET, so a coord build that
    // stops sending `unread_count` leaves `loaded` true, `readFailed` FALSE and
    // a frozen number in state — and the strip took the green arm over it.
    //
    // Found from the nav badge, which polls this same route and had the
    // identical hole; fixing it there first briefly made the nav the MORE
    // careful of the two surfaces reading one scalar.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
        unread_count: 7,
      })
      .mockResolvedValue({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
      });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    // `waitFor` on the CONTENT, not `findBy` on the element. The strip is
    // rendered unconditionally, so `findBy` resolves the instant the component
    // mounts — while the strip still reads "Waiting for coord…" — and the
    // chained assertion then races the head read. It passes only because a
    // mocked GET resolves in a microtask, and loses that race under load.
    const strip = await screen.findByTestId("coord-notifications-health");
    await waitFor(() => expect(strip).toHaveTextContent("7 unread"));
    expect(
      screen.getByTestId("coord-notifications-mark-all-read")
    ).toHaveAttribute("title", expect.stringContaining("ALL 7 unread"));

    await user.click(screen.getByTestId("coord-notifications-refresh"));

    await waitFor(() =>
      expect(strip).toHaveTextContent("These counts stopped updating")
    );
    // Its OWN sentence: nothing is failing here, so telling the operator the
    // feed could not be re-read would send them after an outage that is not
    // happening.
    expect(strip).toHaveTextContent("the counts are no longer being refreshed");
    // Names the READS, not the feed. In the sibling test below the feed has
    // never carried the scalar and only the POST has, so "the feed no longer
    // carries them" would presuppose a feed delivery that never happened —
    // the same over-reach one register down.
    expect(strip).not.toHaveTextContent("the feed is answering");
    // The number is retained and shown — it is real — and no longer quotable.
    expect(strip).toHaveTextContent("7");
    expect(
      screen.getByTestId("coord-notifications-mark-all-read")
    ).not.toHaveAttribute("title", expect.stringContaining("ALL 7"));
  });

  it("keeps mark-all live when the scalar stopped coming back at zero", async () => {
    // The same degrade over a retained ZERO — last round's defect surviving in
    // the scalar-less arm rather than the failed one. `unreadCount` is a frozen
    // `0`, so the affirmative-zero predicate would grey the button out under a
    // strip that is simultaneously saying the counts stopped updating.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification({ read_at: "2026-08-14T11:00:00Z" })],
        next_cursor: null,
        total: 4,
        unread_count: 0,
      })
      .mockResolvedValue({
        notifications: [notification({ read_at: "2026-08-14T11:00:00Z" })],
        next_cursor: null,
        total: 4,
      });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-mark-all-read")
      ).toBeDisabled()
    );

    await user.click(screen.getByTestId("coord-notifications-refresh"));
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notifications-health")
      ).toHaveTextContent("These counts stopped updating")
    );
    expect(
      screen.getByTestId("coord-notifications-mark-all-read")
    ).toBeEnabled();
  });

  it("does not say counts stopped updating before any of them started", async () => {
    // A FIRST read that answers without the scalar is not a read that stopped
    // carrying it. Flagging both alike put "no longer" and "since" in front of
    // an operator who had never had a good read — and, worse, made the arm
    // written for exactly this state unreachable, because it is checked after
    // the stale one.
    httpGet.mockResolvedValue({
      notifications: [notification()],
      next_cursor: null,
      total: 900,
    });
    render(<CoordNotificationsPage />);
    await userEvent
      .setup()
      .click(screen.getByTestId("coord-notifications-unread-only"));

    const strip = await screen.findByTestId("coord-notifications-health");
    await waitFor(() =>
      expect(strip).toHaveTextContent("The unread count did not come back")
    );
    expect(strip).not.toHaveTextContent("no longer");
    expect(strip).not.toHaveTextContent("stopped updating");
    // `total` DID come back, and one missing scalar does not make the other
    // unknown.
    expect(screen.getByTestId("coord-notifications-total")).toHaveTextContent(
      "900 total"
    );
  });

  it("does not let a cursor page stale the head counts", async () => {
    // `pagingFailed` exists in this file precisely so a failed "Load more"
    // cannot paint the head counts stale while the 10s poller is still
    // refreshing them. Writing the scalar verdict from `applyEnvelope` — which
    // both reads call — reintroduced that coupling through the other door: a
    // cursor page answering without the scalar flipped a green strip to
    // "These counts stopped updating", as a direct result of the operator's
    // own click.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: "opaque",
        total: 900,
        unread_count: 7,
      })
      .mockResolvedValue({
        notifications: [notification({ notification_id: "second" })],
        next_cursor: null,
        total: 900,
      });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    // `waitFor` on the CONTENT, not `findBy` on the element. The strip is
    // rendered unconditionally, so `findBy` resolves the instant the component
    // mounts — while the strip still reads "Waiting for coord…" — and the
    // chained assertion then races the head read. It passes only because a
    // mocked GET resolves in a microtask, and loses that race under load.
    const strip = await screen.findByTestId("coord-notifications-health");
    await waitFor(() => expect(strip).toHaveTextContent("7 unread"));

    await user.click(screen.getByTestId("coord-notifications-load-more"));
    await waitFor(() =>
      expect(
        screen.queryByTestId("coord-notifications-load-more")
      ).not.toBeInTheDocument()
    );

    // The page landed and appended; the HEAD counts are the poller's business
    // and are untouched.
    expect(screen.getByTestId("coord-notifications-health")).toHaveTextContent(
      "7 unread"
    );
    expect(
      screen.getByTestId("coord-notifications-mark-all-read")
    ).toHaveAttribute("title", expect.stringContaining("ALL 7 unread"));
  });

  it("treats the mark-read scalar as a delivery, in both directions", async () => {
    // `markRead` writes `unreadCount` and does NOT go through `applyEnvelope`,
    // so when that function became the sole author of the scalar's verdict this
    // door was left behind — and the `scalarSeenRef` gate then made the
    // omission PERMANENT.
    //
    // Against a feed that never carries the scalar, a mark-all wrote a real `0`
    // into state while `scalarSeenRef` stayed false: `scalarStale` could never
    // be set, the "did not come back" arm could never fire again, and the strip
    // settled into a green "you have seen everything coord recorded" over a
    // number the FEED has never delivered — with no read able to dislodge it.
    httpGet.mockResolvedValue({
      notifications: [notification()],
      next_cursor: null,
      total: 900,
    });
    httpPost.mockResolvedValue({ marked: 1, unread_count: 0 });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    const strip = await screen.findByTestId("coord-notifications-health");
    await waitFor(() =>
      expect(strip).toHaveTextContent("The unread count did not come back")
    );

    await markAll(user);
    // coord computed this for the principal just now — it IS current, and the
    // strip is allowed to say so.
    await waitFor(() => expect(strip).toHaveTextContent("Nothing unread"));

    // ...and the next scalar-less head read must be able to take it back.
    await user.click(screen.getByTestId("coord-notifications-refresh"));
    await waitFor(() =>
      expect(strip).toHaveTextContent("These counts stopped updating")
    );
    // ...and the sentence is true in this path too, which is why it names the
    // READS rather than the feed: here the FEED has never carried the scalar
    // and only the mark-read door has.
    expect(strip).toHaveTextContent("the counts are no longer being refreshed");
  });

  it("un-stales the strip when mark-read brings a fresh scalar", async () => {
    // The mirror case. A feed that stops carrying the scalar after a good read
    // leaves the strip amber — correct — and a mark-all then returns a fresh
    // `unread_count`. Leaving the flag set called a number frozen one tick
    // after coord delivered it, and the affirmative-zero disable stopped
    // working on a genuine fresh zero.
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
        unread_count: 7,
      })
      .mockResolvedValue({
        notifications: [notification({ read_at: "2026-08-14T11:00:00Z" })],
        next_cursor: null,
        total: 900,
      });
    httpPost.mockResolvedValue({ marked: 7, unread_count: 0 });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    const strip = await screen.findByTestId("coord-notifications-health");
    await waitFor(() => expect(strip).toHaveTextContent("7 unread"));

    await user.click(screen.getByTestId("coord-notifications-refresh"));
    await waitFor(() =>
      expect(strip).toHaveTextContent("These counts stopped updating")
    );

    await markAll(user);
    await waitFor(() => expect(strip).toHaveTextContent("Nothing unread"));
    // A genuine, current zero — so the affirmative-zero disable works again.
    expect(
      screen.getByTestId("coord-notifications-mark-all-read")
    ).toBeDisabled();
  });

  it("does not let a WRITE's silence stale the counts", async () => {
    // The other half of treating the POST as a delivery: it is a delivery
    // WITHOUT being a read. `POST /mark-read` returns `unread_count` as a
    // courtesy, and a response that omits it says nothing whatever about
    // whether the feed is still carrying the scalar — so its silence must not
    // stale a strip the head reads are keeping current. Making the write count
    // as a read turns every scalar-less mark-read into "the counts are no
    // longer being refreshed" over a feed that is refreshing them fine.
    httpGet.mockResolvedValue({
      notifications: [notification()],
      next_cursor: null,
      total: 900,
      unread_count: 7,
    });
    httpPost.mockResolvedValue({ marked: 7 });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    const strip = await screen.findByTestId("coord-notifications-health");
    await waitFor(() => expect(strip).toHaveTextContent("7 unread"));

    await markAll(user);
    await waitFor(() => expect(httpPost).toHaveBeenCalled());

    expect(strip).not.toHaveTextContent("no longer being refreshed");
    expect(strip).toHaveTextContent("7 unread");
  });

  it("does not let a slow mark-read un-stale a newer read that answered without the scalar", async () => {
    // Three writers touch this scalar — the head read, Load more, and the POST
    // — and treating the POST as a delivery without ORDERING it opened the
    // window one door over: the POST hangs, a newer head read lands carrying
    // nothing and correctly turns the strip amber, and then the POST resolves
    // and paints green over it. The number is honest (coord answered 0 when it
    // processed the write); "current" is not, because a newer read finished
    // afterwards and could not confirm one.
    let resolvePost: ((v: unknown) => void) | null = null;
    httpPost.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        })
    );
    httpGet
      .mockResolvedValueOnce({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
        unread_count: 7,
      })
      .mockResolvedValue({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
      });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    const strip = await screen.findByTestId("coord-notifications-health");
    await waitFor(() => expect(strip).toHaveTextContent("7 unread"));

    // The POST goes out and hangs.
    await markAll(user);
    await waitFor(() => expect(httpPost).toHaveBeenCalled());

    // A newer head read lands, carrying no scalar.
    await user.click(screen.getByTestId("coord-notifications-refresh"));
    await waitFor(() =>
      expect(strip).toHaveTextContent("These counts stopped updating")
    );

    // Now the superseded POST answers.
    await act(async () => {
      resolvePost?.({ marked: 7, unread_count: 0 });
      await Promise.resolve();
    });

    // Its number may be applied — it is the newest one anybody delivered — but
    // the verdict stands, because a newer READ finished without confirming it.
    expect(strip).toHaveTextContent("These counts stopped updating");
    expect(strip).not.toHaveTextContent(
      "you have seen everything coord recorded"
    );
  });

  describe("the ?ref= banner", () => {
    // The banner reads `window.location` once on mount. The outer `beforeEach`
    // puts the URL back to `/` for every test in the file, so this leaves no
    // residue for whatever is added after it.
    function withRef(ref: string) {
      window.history.replaceState(
        {},
        "",
        `/admin/coord/notifications?ref=${ref}`
      );
    }

    it("blames the feed only when the FEED failed, not when mark-read did", async () => {
      // `error` is the page's one error line and mark-read writes to it, so
      // consulting it here made a rejected POST report "the feed above failed
      // to load" about a feed that had loaded perfectly well — and told the
      // operator the wrong thing to go and fix.
      httpGet.mockResolvedValue({
        notifications: [notification()],
        next_cursor: null,
        total: 900,
        unread_count: 137,
      });
      httpPost.mockRejectedValue(new Error("mark-read failed: 500 - boom"));
      withRef(UUID_B);
      const user = userEvent.setup();
      render(<CoordNotificationsPage />);

      // UUID_B is not on the page, so the banner SETTLES on its last arm.
      // Not "starts" — it starts on the loading arm, which is the whole reason
      // this has to wait on the content: the banner renders as soon as
      // `linkedRef` is set from the mount effect, before the head read lands,
      // and `findBy` resolves on element EXISTENCE.
      await waitFor(() =>
        expect(
          screen.getByTestId("coord-notifications-linked-ref")
        ).toHaveTextContent(/not on the page that is loaded/)
      );

      await user.click(screen.getByTestId("coord-notification-mark-read"));
      await screen.findByText(/Could not mark read/);
      expect(
        screen.getByTestId("coord-notifications-linked-ref")
      ).toHaveTextContent(/not on the page that is loaded/);
      expect(
        screen.getByTestId("coord-notifications-linked-ref")
      ).not.toHaveTextContent(/feed above failed to load/);
    });

    it("does not send the operator to a Load more that just failed", async () => {
      // The banner's fallback arm ends "…clear them or load more". A failed
      // PAGE leaves the head counts fresh — so the strip must NOT go stale —
      // while making that exact instruction the wrong one.
      httpGet
        .mockResolvedValueOnce({
          notifications: [notification()],
          next_cursor: "cursor-1",
          total: 900,
          unread_count: 137,
        })
        .mockRejectedValue(new Error("GET …/notifications failed: 500 - boom"));
      withRef(UUID_B);
      const user = userEvent.setup();
      render(<CoordNotificationsPage />);

      await screen.findByTestId("coord-notification-row");
      await user.click(screen.getByTestId("coord-notifications-load-more"));

      // The sentence has to name the BUTTON. This assertion used to read
      // `/could not be looked up/`, which is the shared head-failure arm — so
      // it passed while the banner said "the feed above failed to load" about a
      // feed the strip was painting green, one element up.
      await waitFor(() =>
        expect(
          screen.getByTestId("coord-notifications-linked-ref")
        ).toHaveTextContent(/loading more failed/)
      );
      expect(
        screen.getByTestId("coord-notifications-linked-ref")
      ).not.toHaveTextContent(/feed above failed to load/);
      // …and the strip stays green: the head read never failed.
      expect(screen.getByTestId("coord-notifications-health")).toHaveAttribute(
        "data-health-level",
        "green"
      );
    });

    it("stops blaming a Load more that a Refresh has since discarded", async () => {
      // `fetchHead(false)` restarts the walk, so the old walk's failure goes
      // with it. Only the filter effect used to reset `pagingFailed`; Refresh
      // calls the same function and did not — and when the new head answers
      // with no cursor the Load more button is gone, leaving the banner telling
      // the operator to press a button that is not there.
      httpGet
        .mockResolvedValueOnce({
          notifications: [notification()],
          next_cursor: "cursor-1",
          total: 900,
          unread_count: 137,
        })
        .mockRejectedValueOnce(
          new Error("GET …/notifications failed: 500 - boom")
        )
        .mockResolvedValue({
          notifications: [notification()],
          next_cursor: null,
          total: 900,
          unread_count: 137,
        });
      withRef(UUID_B);
      const user = userEvent.setup();
      render(<CoordNotificationsPage />);

      await screen.findByTestId("coord-notification-row");
      await user.click(screen.getByTestId("coord-notifications-load-more"));
      await waitFor(() =>
        expect(
          screen.getByTestId("coord-notifications-linked-ref")
        ).toHaveTextContent(/loading more failed/)
      );

      await user.click(screen.getByTestId("coord-notifications-refresh"));

      await waitFor(() =>
        expect(
          screen.getByTestId("coord-notifications-linked-ref")
        ).not.toHaveTextContent(/loading more failed/)
      );
      // The new head carries no cursor, so there is no button to point at.
      expect(
        screen.queryByTestId("coord-notifications-load-more")
      ).not.toBeInTheDocument();
      // Back to the honest fallback: not on this page, and why.
      expect(
        screen.getByTestId("coord-notifications-linked-ref")
      ).toHaveTextContent(/not on the page that is loaded/);
    });

    it("reports the migration, not a missing event, while the table is absent", async () => {
      // With no table there is no page for the event to be absent FROM, so
      // "not on the page that is loaded — clear the filters" would report a
      // deployment state as a fact about this event.
      httpGet.mockRejectedValue(
        new Error("GET …/notifications failed: 503 - schema_migration_pending")
      );
      withRef(UUID_B);
      render(<CoordNotificationsPage />);

      await waitFor(() =>
        expect(
          screen.getByTestId("coord-notifications-linked-ref")
        ).toHaveTextContent(/deployment state, not a missing event/)
      );
    });

    it("still blames the feed when the feed is what failed", async () => {
      httpGet.mockRejectedValue(
        new Error("GET /api/v1/operations/notifications failed: 500 - boom")
      );
      withRef(UUID_B);
      render(<CoordNotificationsPage />);

      await waitFor(() =>
        expect(
          screen.getByTestId("coord-notifications-linked-ref")
        ).toHaveTextContent(/feed above failed to load/)
      );
    });
  });
});

// ---------------------------------------------------------------------------
// Plan `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
// Phase 8 — the feed is the operator's record of what agents did.
// ---------------------------------------------------------------------------

describe("CoordNotificationsPage — agent actions", () => {
  const UUID_C = "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d";

  beforeEach(() => {
    httpGet.mockReset();
    httpPost.mockReset();
    window.history.replaceState({}, "", "/");
  });

  it("lists unread rows before read ones, each group in coord's order", async () => {
    httpGet.mockResolvedValue({
      notifications: [
        notification({
          notification_id: UUID_A,
          summary: "newest, already read",
          read_at: "2026-09-18T11:00:00Z",
        }),
        notification({ notification_id: UUID_B, summary: "middle, unread" }),
        notification({ notification_id: UUID_C, summary: "oldest, unread" }),
      ],
      next_cursor: null,
      total: 3,
      unread_count: 2,
    });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);
    await user.click(screen.getByTestId("coord-notifications-unread-only"));

    await waitFor(() =>
      expect(screen.getAllByTestId("coord-notification-summary")).toHaveLength(
        3
      )
    );
    expect(
      screen
        .getAllByTestId("coord-notification-summary")
        .map((el) => el.textContent)
    ).toEqual(["middle, unread", "oldest, unread", "newest, already read"]);
  });

  it("keeps unread before read across a Load more, walking page 1's cursor", async () => {
    httpGet
      // The unread-only read the page opens with.
      .mockResolvedValueOnce({ notifications: [], total: 3, unread_count: 2 })
      .mockResolvedValueOnce({
        notifications: [
          notification({
            notification_id: UUID_A,
            summary: "A — page 1, read",
            read_at: "2026-09-18T11:00:00Z",
          }),
          notification({
            notification_id: UUID_B,
            summary: "B — page 1, unread",
          }),
        ],
        next_cursor: "page-1-cursor",
        total: 3,
        unread_count: 2,
      })
      .mockResolvedValueOnce({
        notifications: [
          notification({
            notification_id: UUID_C,
            summary: "C — page 2, unread",
          }),
        ],
        next_cursor: null,
        total: 3,
        unread_count: 2,
      });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);
    await user.click(screen.getByTestId("coord-notifications-unread-only"));

    await user.click(
      await screen.findByTestId("coord-notifications-load-more")
    );

    await waitFor(() =>
      expect(screen.getAllByTestId("coord-notification-summary")).toHaveLength(
        3
      )
    );
    expect(
      screen
        .getAllByTestId("coord-notification-summary")
        .map((el) => el.textContent)
    ).toEqual(["B — page 1, unread", "C — page 2, unread", "A — page 1, read"]);
    expect(httpGet).toHaveBeenCalledTimes(3);
    expect(String(httpGet.mock.calls[2][0])).toContain("cursor=page-1-cursor");
  });

  it("says how a sensitive agent action can be undone", async () => {
    httpGet.mockResolvedValue({
      notifications: [
        notification({
          kind: "agent_took_sensitive_action",
          summary: "An agent force-pushed main on qontinui-web",
          detail: {
            action: "force_push",
            reversible: "restore",
            undo: "git_write_ledger:4821",
          },
        }),
      ],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    // An ordinary way back is on most rows, so it waits in the opened row; the
    // kind has a hand-written label.
    expect(
      await screen.findByText("Sensitive agent action")
    ).toBeInTheDocument();
    expect(screen.queryByTestId("coord-notification-reversible")).toBeNull();
    // The undo handle is expanded-only.
    expect(screen.queryByTestId("coord-notification-undo")).toBeNull();

    await user.click(screen.getByTestId("coord-notification-summary"));
    const undo = await screen.findByTestId("coord-notification-undo");
    expect(undo).toHaveTextContent("git_write_ledger:4821");
    expect(undo).toHaveTextContent("Can be restored.");
    // Not repeated in the raw detail list beside it.
    const detail = screen.getByTestId("coord-notification-detail");
    expect(detail.textContent?.match(/git_write_ledger:4821/g)).toHaveLength(1);
    expect(detail).toHaveTextContent("force_push");
  });

  it("says 'cannot be undone' on the line for reversible: no", async () => {
    httpGet.mockResolvedValue({
      notifications: [
        notification({
          kind: "agent_took_sensitive_action",
          summary: "An agent published qontinui-schemas 0.9.0",
          detail: { action: "publish", reversible: "no" },
        }),
      ],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    render(<CoordNotificationsPage />);

    expect(
      await screen.findByTestId("coord-notification-reversible")
    ).toHaveTextContent("cannot be undone");
  });

  it("claims nothing about reversibility when the row states none", async () => {
    httpGet.mockResolvedValue({
      notifications: [
        notification({
          kind: "agent_took_sensitive_action",
          summary: "An agent enrolled a repository",
          detail: { action: "repo_enrolled" },
        }),
      ],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    render(<CoordNotificationsPage />);

    await screen.findByTestId("coord-notification-row");
    expect(screen.queryByTestId("coord-notification-reversible")).toBeNull();
  });

  it("does not render reversibility on other kinds, even if detail carries it", async () => {
    httpGet.mockResolvedValue({
      notifications: [
        notification({ detail: { reversible: "no", undo: "x" } }),
      ],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    render(<CoordNotificationsPage />);

    await screen.findByTestId("coord-notification-row");
    expect(screen.queryByTestId("coord-notification-reversible")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Plan `2027-01-01-ux-operator-pages-batch-1` phase 5 — sections and folds.
// ---------------------------------------------------------------------------

describe("CoordNotificationsPage — sorted and folded", () => {
  const id = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  /** A review hold an agent released on evidence: the commonest event. */
  const hold = (n: number, over: Record<string, unknown> = {}) =>
    notification({
      notification_id: id(n),
      kind: "agent_took_sensitive_action",
      summary: `A device took a sensitive action on qontinui/qontinui-web#${n}@abc (roll-forward reversible)`,
      detail: {
        action: "other",
        via: "agent_evidence",
        reversible: "roll-forward",
      },
      pr_number: n,
      ...over,
    });
  const published = notification({
    notification_id: id(900),
    kind: "agent_took_sensitive_action",
    summary:
      "A device published the price on qontinui.io (roll-forward reversible)",
    detail: { action: "publish", reversible: "roll-forward" },
    repo: null,
    pr_number: null,
  });

  beforeEach(() => {
    httpGet.mockReset();
    httpPost.mockReset();
    window.history.replaceState({}, "", "/");
  });

  it("puts the unusual event first and folds the repeats", async () => {
    httpGet.mockResolvedValue({
      notifications: [hold(1), hold(2), published, hold(3)],
      next_cursor: "older",
      total: 5900,
      unread_count: 5800,
    });
    render(<CoordNotificationsPage />);

    const look = await screen.findByTestId("coord-notifications-section-look");
    expect(look).toHaveTextContent("Published the price on qontinui.io");
    const routine = screen.getByTestId("coord-notifications-section-routine");
    expect(
      within(routine).getByTestId("coord-notification-group-title")
    ).toHaveTextContent("Released a review hold 3 times");
    expect(within(routine).queryByTestId("coord-notification-row")).toBeNull();
    expect(
      look.compareDocumentPosition(routine) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // The strip says what its number covers.
    const strip = screen.getByTestId("coord-notifications-health");
    expect(strip).toHaveTextContent("1 to look at first in the newest 4");
    expect(strip).toHaveTextContent("5,796 older not sorted yet");
  });

  it("marks exactly the routine rows, and keeps the unusual one", async () => {
    httpGet.mockResolvedValue({
      notifications: [hold(1), published, hold(2)],
      next_cursor: null,
      total: 3,
      unread_count: 3,
    });
    httpPost.mockResolvedValue({ marked: 2, unread_count: 1 });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await user.click(
      await screen.findByTestId("coord-notifications-mark-routine-read")
    );
    await confirmRoutine(user);
    await waitFor(() =>
      expect(
        screen.queryByTestId("coord-notifications-section-routine")
      ).toBeNull()
    );
    expect(httpPost).toHaveBeenCalledTimes(1);
    expect(httpPost.mock.calls[0][1]).toEqual({
      notification_ids: [id(1), id(2)],
    });
    expect(
      screen.getByTestId("coord-notifications-section-look")
    ).toHaveTextContent("Published the price");
  });

  it("opens a fold to its events, in steps", async () => {
    httpGet.mockResolvedValue({
      notifications: Array.from({ length: 25 }, (_, i) => hold(i + 1)),
      next_cursor: null,
      total: 25,
      unread_count: 25,
    });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await user.click(
      await screen.findByTestId("coord-notification-group-title")
    );
    expect(screen.getAllByTestId("coord-notification-row")).toHaveLength(20);
    await user.click(screen.getByTestId("coord-notification-group-more"));
    expect(screen.getAllByTestId("coord-notification-row")).toHaveLength(25);
  });

  it("opens the fold a ?ref= link points into, past the first step", async () => {
    window.history.replaceState(
      {},
      "",
      `/admin/coord/notifications?ref=${id(24)}`
    );
    httpGet.mockResolvedValue({
      notifications: Array.from({ length: 25 }, (_, i) =>
        hold(i + 1, { read_at: "2026-12-30T10:00:00Z" })
      ),
      next_cursor: null,
      total: 25,
      unread_count: 0,
    });
    render(<CoordNotificationsPage />);

    expect(
      await screen.findByTestId("coord-notification-detail")
    ).toHaveTextContent(id(24));
    // Its target had been read, so the page must not ask for unread rows only.
    expect(String(httpGet.mock.calls.at(-1)?.[0])).not.toContain("unread_only");
  });

  it("walks every older page on one click", async () => {
    const page = (n: number, cursor: string | null) => ({
      notifications: [hold(n)],
      next_cursor: cursor,
      total: 3,
      unread_count: 3,
    });
    httpGet
      .mockResolvedValueOnce(page(1, "c1"))
      .mockResolvedValueOnce(page(2, "c2"))
      .mockResolvedValueOnce(page(3, null));
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    await user.click(await screen.findByTestId("coord-notifications-load-all"));
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-notification-group-title")
      ).toHaveTextContent("3 times")
    );
    expect(String(httpGet.mock.calls[2][0])).toContain("cursor=c2");
    expect(screen.queryByTestId("coord-notifications-load-all")).toBeNull();
  });

  it("shows the whole sentence and the document link in an opened row", async () => {
    httpGet.mockResolvedValue({
      notifications: [
        notification({
          kind: "policy_document_changed",
          summary: "Policy document git-operations was changed by a session",
          detail: {
            document: "git-operations",
            document_kind: "policy",
            from_version: 3,
            to_version: 4,
          },
          repo: null,
          pr_number: null,
        }),
      ],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);

    const line = await screen.findByTestId("coord-notification-summary");
    expect(line).toHaveTextContent(/^Policy git-operations changed$/);
    await user.click(line);
    expect(
      screen.getByTestId("coord-notification-full-sentence")
    ).toHaveTextContent(
      "Policy document git-operations was changed by a session"
    );
    expect(
      screen.getByTestId("coord-notification-document-link")
    ).toHaveAttribute(
      "href",
      "/admin/coord/prompt-documents?kind=policy&name=git-operations"
    );
  });

  it("ends a walk that Refresh has overtaken, so no page goes missing", async () => {
    let answerWalk: ((v: unknown) => void) | null = null;
    const head = {
      notifications: [hold(1)],
      next_cursor: "c1",
      total: 9,
      unread_count: 9,
    };
    httpGet
      .mockResolvedValueOnce(head)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerWalk = resolve;
          })
      )
      .mockResolvedValue(head);
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);
    await user.click(await screen.findByTestId("coord-notifications-load-all"));
    await user.click(screen.getByTestId("coord-notifications-refresh"));
    await waitFor(() =>
      expect(screen.getByTestId("coord-notifications-load-all")).toBeEnabled()
    );
    await act(async () => {
      answerWalk!({ ...head, notifications: [hold(6)], next_cursor: "c6" });
      await Promise.resolve();
    });
    expect(screen.getAllByTestId("coord-notification-row")).toHaveLength(1);

    await user.click(screen.getByTestId("coord-notifications-load-more"));
    await waitFor(() => expect(httpGet).toHaveBeenCalledTimes(4));
    expect(String(httpGet.mock.calls[3][0])).toContain("cursor=c1");
  });

  it("does not offer a bulk mark while the set is still growing", async () => {
    httpGet
      .mockResolvedValueOnce({
        notifications: [hold(1), hold(2)],
        next_cursor: "c1",
        total: 9,
        unread_count: 9,
      })
      .mockImplementation(() => new Promise(() => {}));
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);
    const routine = await screen.findByTestId(
      "coord-notifications-mark-routine-read"
    );
    expect(routine).toBeEnabled();
    await user.click(screen.getByTestId("coord-notifications-load-all"));
    expect(routine).toBeDisabled();
  });

  it("shows a mark that lands after the filter was changed", async () => {
    let answerMark: ((v: unknown) => void) | null = null;
    httpGet.mockResolvedValue({
      notifications: [hold(1)],
      next_cursor: null,
      total: 1,
      unread_count: 1,
    });
    httpPost.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerMark = resolve;
        })
    );
    const user = userEvent.setup();
    render(<CoordNotificationsPage />);
    await user.click(
      await screen.findByTestId("coord-notifications-mark-routine-read")
    );
    await confirmRoutine(user);
    await pickFilter(user, "Sensitive agent action");
    await waitFor(() => expect(httpGet).toHaveBeenCalledTimes(2));
    await screen.findByTestId("coord-notification-row");
    await act(async () => {
      answerMark!({ marked: 1, unread_count: 0 });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByTestId("coord-notification-row")).toBeNull()
    );
  });

  describe("on a later poll", () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const nextPoll = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

    it("offers the older pages when the first read failed and a poll recovers", async () => {
      httpGet.mockRejectedValueOnce(new Error("HTTP 500")).mockResolvedValue({
        notifications: [hold(1)],
        next_cursor: "c1",
        total: 5900,
        unread_count: 5900,
      });
      render(<CoordNotificationsPage />);
      await screen.findByTestId("coord-notifications-unknown");
      await nextPoll();
      expect(
        await screen.findByTestId("coord-notifications-load-more")
      ).toBeInTheDocument();
    });

    it("drops a row that was read somewhere else, and keeps older pages", async () => {
      const page = (ns: unknown[], cursor: string | null) => ({
        notifications: ns,
        next_cursor: cursor,
        total: 9,
        unread_count: 9,
      });
      const named = (n: number, summary: string) =>
        notification({ notification_id: id(n), summary });
      httpGet
        .mockResolvedValueOnce(
          page([named(1, "one"), named(2, "two"), named(3, "three")], "c")
        )
        // The poll covers down to `two`; `one` was read in another tab.
        .mockResolvedValue(page([named(0, "zero"), named(2, "two")], "p"));
      render(<CoordNotificationsPage />);
      await screen.findByText("one");
      await nextPoll();
      await screen.findByText("zero");
      expect(screen.queryByText("one")).toBeNull();
      expect(
        screen
          .getAllByTestId("coord-notification-summary")
          .map((el) => el.textContent)
      ).toEqual(["zero", "two", "three"]);
    });

    const answer = (ns: unknown[], cursor: string | null, unread: number) => ({
      notifications: ns,
      next_cursor: cursor,
      total: unread,
      unread_count: unread,
    });
    const named = (n: number, summary: string) =>
      notification({ notification_id: id(n), summary });

    it("starts again when rows below the poll were read somewhere else", async () => {
      httpGet
        .mockResolvedValueOnce(
          answer([named(1, "one"), named(2, "two"), named(3, "three")], "c", 9)
        )
        .mockResolvedValue(answer([named(1, "one")], "p", 2));
      render(<CoordNotificationsPage />);
      await screen.findByText("three");
      await nextPoll();
      await waitFor(() => expect(screen.queryByText("three")).toBeNull());
      await userEvent
        .setup({ advanceTimers: vi.advanceTimersByTime })
        .click(screen.getByTestId("coord-notifications-load-more"));
      expect(
        httpGet.mock.calls.some(([url]) => String(url).includes("cursor=p"))
      ).toBe(true);
    });

    it("keeps a walk going when a poll only reaches past the list", async () => {
      let answerWalk: ((v: unknown) => void) | null = null;
      httpGet
        .mockResolvedValueOnce(answer([named(1, "one")], "c", 9))
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answerWalk = resolve;
            })
        )
        .mockResolvedValue(answer([named(1, "one"), named(2, "two")], "p", 9));
      render(<CoordNotificationsPage />);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(
        await screen.findByTestId("coord-notifications-load-all")
      );
      await nextPoll();
      await screen.findByText("two");
      await act(async () => {
        answerWalk!(answer([named(2, "two"), named(3, "three")], null, 9));
        await Promise.resolve();
      });
      expect(
        screen
          .getAllByTestId("coord-notification-summary")
          .map((el) => el.textContent)
      ).toEqual(["one", "two", "three"]);
    });

    it("keeps the loaded list when the lower count is this page's own mark", async () => {
      httpGet
        .mockResolvedValueOnce(
          answer([named(1, "one"), named(2, "two"), named(3, "three")], "c", 3)
        )
        // coord has committed the mark; its answer has not arrived here.
        .mockResolvedValue(answer([named(1, "one")], "p", 2));
      httpPost.mockImplementation(() => new Promise(() => {}));
      render(<CoordNotificationsPage />);
      await screen.findByText("three");
      await userEvent
        .setup({ advanceTimers: vi.advanceTimersByTime })
        .click(screen.getAllByTestId("coord-notification-mark-read")[1]!);
      await nextPoll();
      expect(httpGet).toHaveBeenCalledTimes(2);
      expect(screen.getByText("three")).toBeInTheDocument();
    });

    it("does not report a failure that a Refresh has already answered over", async () => {
      let failPoll: ((e: Error) => void) | null = null;
      httpGet
        .mockResolvedValueOnce(answer([named(1, "one")], "c", 9))
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              failPoll = reject;
            })
        )
        .mockResolvedValue(
          answer([named(2, "newer"), named(1, "one")], "c", 9)
        );
      render(<CoordNotificationsPage />);
      await screen.findByText("one");
      await nextPoll();
      await userEvent
        .setup({ advanceTimers: vi.advanceTimersByTime })
        .click(screen.getByTestId("coord-notifications-refresh"));
      await screen.findByText("newer");
      await act(async () => {
        failPoll!(new Error("timeout"));
        await Promise.resolve();
      });
      expect(screen.queryByText(/Failed to load/)).toBeNull();
      expect(
        screen.getByTestId("coord-notifications-health")
      ).not.toHaveTextContent("stopped updating");
    });

    it("ignores a poll that a Refresh has overtaken", async () => {
      let answerPoll: ((v: unknown) => void) | null = null;
      httpGet
        .mockResolvedValueOnce(answer([named(1, "one")], "c", 9))
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answerPoll = resolve;
            })
        )
        .mockResolvedValue(
          answer([named(2, "newer"), named(1, "one")], "c", 9)
        );
      render(<CoordNotificationsPage />);
      await screen.findByText("one");
      await nextPoll();
      await userEvent
        .setup({ advanceTimers: vi.advanceTimersByTime })
        .click(screen.getByTestId("coord-notifications-refresh"));
      await screen.findByText("newer");
      await act(async () => {
        answerPoll!(answer([named(1, "one")], "c", 8));
        await Promise.resolve();
      });
      expect(screen.getByText("newer")).toBeInTheDocument();
    });

    it("marks what the question named, not what arrived behind it", async () => {
      const feed = (ns: unknown[]) => ({
        notifications: ns,
        next_cursor: null,
        total: 9,
        unread_count: 9,
      });
      httpGet.mockResolvedValue(feed([hold(1)]));
      httpPost.mockResolvedValue({ marked: 1, unread_count: 8 });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<CoordNotificationsPage />);
      await screen.findByTestId("coord-notification-row");
      await pickFilter(user, "Sensitive agent action");
      await screen.findByTestId("coord-notification-row");
      await user.click(screen.getByTestId("coord-notifications-mark-all-read"));
      const ask = await screen.findByTestId(
        "coord-notifications-mark-all-confirm"
      );
      httpGet.mockResolvedValue(feed([hold(2), hold(1)]));
      await nextPoll();
      await screen.findByTestId("coord-notification-group-title");
      expect(ask).toHaveTextContent("Mark the 1 shown as read?");
      await user.click(
        within(ask).getByRole("button", { name: "Mark 1 read" })
      );
      await waitFor(() => expect(httpPost).toHaveBeenCalledTimes(1));
      expect(httpPost.mock.calls[0][1]).toEqual({ notification_ids: [id(1)] });
    });

    it("keeps an opened event open when a second one folds with it", async () => {
      const feed = (ns: unknown[]) => ({
        notifications: ns,
        next_cursor: null,
        total: 9,
        unread_count: 9,
      });
      httpGet.mockResolvedValue(feed([hold(1)]));
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<CoordNotificationsPage />);
      await user.click(await screen.findByTestId("coord-notification-summary"));
      expect(
        screen.getByTestId("coord-notification-detail")
      ).toBeInTheDocument();
      httpGet.mockResolvedValue(feed([hold(2), hold(1)]));
      await nextPoll();
      await screen.findByTestId("coord-notification-group-title");
      expect(screen.getByTestId("coord-notification-detail")).toHaveTextContent(
        id(1)
      );
    });

    it("starts the list again when the poll does not reach the rows held", async () => {
      // A laptop slept: more than a poll's page arrived. Joining the new page
      // to the old rows would hide every event between them.
      httpGet
        .mockResolvedValueOnce({
          notifications: [published],
          next_cursor: null,
          total: 1,
          unread_count: 1,
        })
        .mockResolvedValue({
          notifications: [hold(1), hold(2)],
          next_cursor: "gap",
          total: 300,
          unread_count: 300,
        });
      render(<CoordNotificationsPage />);
      await screen.findByText(/Published the price/);

      await nextPoll();
      await screen.findByTestId("coord-notification-group-title");
      expect(screen.queryByText(/Published the price/)).toBeNull();
      // The cursor of the new head, so "Load older" walks through the gap.
      expect(
        screen.getByTestId("coord-notifications-load-more")
      ).toBeInTheDocument();
    });

    it("does not bring back a marked row from a poll sent before the mark", async () => {
      let answerPoll: ((v: unknown) => void) | null = null;
      const feed = {
        notifications: [published, hold(1)],
        next_cursor: null,
        total: 2,
        unread_count: 2,
      };
      httpGet.mockResolvedValueOnce(feed).mockImplementation(
        () =>
          new Promise((resolve) => {
            answerPoll = resolve;
          })
      );
      httpPost.mockResolvedValue({ marked: 1, unread_count: 1 });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<CoordNotificationsPage />);
      await screen.findByText(/Published the price/);
      await nextPoll();
      expect(answerPoll).not.toBeNull();

      await user.click(
        screen.getByTestId("coord-notifications-mark-routine-read")
      );
      await confirmRoutine(user);
      await waitFor(() =>
        expect(
          screen.queryByTestId("coord-notifications-section-routine")
        ).toBeNull()
      );
      await act(async () => {
        answerPoll!(feed);
        await Promise.resolve();
      });
      expect(
        screen.queryByTestId("coord-notifications-section-routine")
      ).toBeNull();
    });

    it("marks the routine events it asked about, not one that came in since", async () => {
      const feed = (...rows: unknown[]) => ({
        notifications: rows,
        next_cursor: null,
        total: rows.length,
        unread_count: rows.length,
      });
      httpGet
        .mockResolvedValueOnce(feed(hold(1), hold(2)))
        .mockResolvedValue(feed(hold(3), hold(1), hold(2)));
      httpPost.mockResolvedValue({ marked: 2, unread_count: 1 });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<CoordNotificationsPage />);
      const button = await screen.findByTestId(
        "coord-notifications-mark-routine-read"
      );
      await user.click(button);
      await nextPoll();
      await waitFor(() => expect(button).toHaveTextContent("Mark 3 routine"));
      expect(
        screen.getByTestId("coord-notifications-mark-all-confirm")
      ).toHaveTextContent("Mark 2 routine events as read?");
      await confirmRoutine(user);
      await waitFor(() => expect(httpPost).toHaveBeenCalledTimes(1));
      expect(httpPost.mock.calls[0][1]).toEqual({
        notification_ids: [id(1), id(2)],
      });
      await waitFor(() => expect(button).toHaveTextContent("Mark 1 routine"));
    });
  });
});
