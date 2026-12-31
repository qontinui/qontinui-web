/**
 * The "Your workspaces" section, through the real hook and the real client:
 * only `httpClient.fetch` is scripted, so what a state shows is what that answer
 * from the backend shows.
 *
 * jsdom cannot make a trusted click, so the synthetic-click guard is replaced
 * by a switch: off for the flows, on for the test that a script cannot accept.
 * Timers are faked and run on by themselves, so the pauses can be skipped.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({
  fetch: vi.fn(),
  synthetic: false,
  search: "",
  toast: vi.fn(),
}));

vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: fx.fetch },
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { id: "u1" } }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(fx.search),
}));
vi.mock("sonner", () => ({ toast: { warning: fx.toast } }));
vi.mock("@/components/ui/destructive-button", async () => {
  const { Button } = await import("@/components/ui/button");
  return { DestructiveButton: Button, isSyntheticClick: () => fx.synthetic };
});

import type {
  AccountWorkspace,
  AccountWorkspaceDevice,
} from "@/lib/api/operations/accountWorkspaces";
import { YourWorkspaces } from "./YourWorkspaces";

const ACME = "7d1e5b8a-3c2f-4a6e-9b0d-1f2e3a4b5c6d";
const HOME = "8e2f6c9b-4d30-4b7f-8c1e-2a3f4b5c6d7e";
const ANY_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/i;

function device(
  name: string,
  over: Partial<AccountWorkspaceDevice> = {}
): AccountWorkspaceDevice {
  return {
    device_id: `id-${name}`,
    name,
    paired: true,
    bound: false,
    // A bound computer is always connected; a homed one can be on its own.
    connected: over.bound ?? false,
    unbound_reason: null,
    bindable: false,
    autobind: "account",
    ...over,
  };
}

const ACCEPTED = {
  accepted_at: "2026-12-01T09:00:00Z",
  accepted_via: "web",
};
/** The answer on record, which coord always sends with these states. */
const ON_RECORD: Record<string, Partial<AccountWorkspace>> = {
  live: ACCEPTED,
  lapsed: ACCEPTED,
  withdrawn: { ...ACCEPTED, withdrawn_at: "2026-12-02T09:00:00Z" },
};

function workspace(over: Partial<AccountWorkspace> = {}): AccountWorkspace {
  return {
    tenant_id: ACME,
    slug: "acme",
    display_name: "Acme Ops",
    state: "awaiting_acceptance",
    accepted_at: null,
    accepted_via: null,
    withdrawn_at: null,
    devices: [device("studio")],
    ...ON_RECORD[over.state ?? ""],
    ...over,
  };
}

const LIVE = workspace({
  state: "live",
  devices: [
    device("studio", { bound: true, bindable: true }),
    device("laptop", { bound: true, bindable: true }),
    device("spare", { bindable: true }),
  ],
});

/** The user was removed, and one computer can still be reached. */
const ENDED = workspace({
  state: "membership_ended",
  devices: [device("studio", { connected: true }), device("spare")],
});

type Scripted = Response | Error | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}
const listing = (...tenants: AccountWorkspace[]) => json({ tenants });

/** Answer reads and writes from their own queues; the last read repeats. */
function script({
  reads,
  writes = [],
}: {
  reads: Scripted[];
  writes?: Scripted[];
}) {
  const answer = async (next: Scripted | undefined) => {
    if (!next) throw new Error("unscripted request");
    if (next instanceof Error) throw next;
    return (await next).clone();
  };
  fx.fetch.mockImplementation((_url: string, init?: RequestInit) =>
    init?.method === "PUT"
      ? answer(writes.shift())
      : answer(reads.length > 1 ? reads.shift() : reads[0])
  );
}

const puts = () =>
  fx.fetch.mock.calls.filter(([, init]) => init?.method === "PUT");

function show() {
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <YourWorkspaces />
    </QueryClientProvider>
  );
  return { ...view, client };
}

const card = (name = "Acme Ops (acme)") =>
  screen.findByRole("listitem", { name });
const acceptButton = () =>
  screen.findByRole("button", {
    name: "Use on all my computers: Acme Ops (acme)",
  });
/** The same button while its choice is being saved. */
const busyButton = (says: string) =>
  screen.findByRole("button", { name: `${says}: Acme Ops (acme)` });
const stopButton = () =>
  screen.findByRole("button", {
    name: "Stop using on my computers: Acme Ops (acme)",
  });
const confirmButton = (name = "Use on all my computers") =>
  screen.findByRole("button", { name });
/** Open the dialog from the card and say yes in it. */
const accept = async () => {
  fireEvent.click(await acceptButton());
  fireEvent.click(await confirmButton());
};
const withdraw = async () => {
  fireEvent.click(await stopButton());
  fireEvent.click(await confirmButton("Stop using"));
};
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const readAgain = async (client: QueryClient) => {
  await act(() => client.refetchQueries());
  await pass(10);
};
const gets = () => fx.fetch.mock.calls.length - puts().length;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fx.fetch.mockReset();
  fx.toast.mockReset();
  fx.synthetic = false;
  fx.search = "";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the list", () => {
  it("shows neither an answer nor an absence while loading", () => {
    script({ reads: [new Promise<Response>(() => {})] });
    show();
    expect(
      screen.getByRole("status", { name: "Loading your workspaces" })
    ).toBeInTheDocument();
    expect(screen.queryByText(/not a member/)).toBeNull();
  });

  it("puts the ones waiting for an answer first, then those in use", async () => {
    const at = (tenant_id: string, display_name: string, state: string) =>
      workspace({ tenant_id, display_name, state });
    script({
      reads: [
        listing(
          at("1", "A withdrawn", "withdrawn"),
          at("2", "B live", "live"),
          at("3", "C no role", "membership_start_unknown"),
          at("4", "D lapsed", "lapsed"),
          at("5", "E waiting", "awaiting_acceptance")
        ),
      ],
    });
    show();
    await card("E waiting (acme)");
    expect(
      screen
        .getAllByRole("heading", { level: 4 })
        .map((heading) => heading.textContent)
    ).toEqual(["D lapsed", "E waiting", "B live", "A withdrawn", "C no role"]);
    expect(screen.getByText("2 waiting for you")).toBeInTheDocument();
  });

  it("never shows a workspace already in use as an invitation", async () => {
    script({ reads: [listing(LIVE)] });
    show();
    const mine = await card();
    expect(within(mine).getByText("In use")).toBeInTheDocument();
    expect(screen.queryByText(/waiting for you/i)).toBeNull();
    expect(screen.queryByText(/You were added/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: /on all my computers/ })
    ).toBeNull();
  });

  it("names workspaces, never by id, and tells same-named ones apart", async () => {
    script({
      reads: [
        listing(
          workspace(),
          workspace({ tenant_id: HOME, slug: HOME, display_name: null }),
          workspace({ tenant_id: "3", slug: "acme-2" })
        ),
      ],
    });
    const { container } = show();
    await card("Unnamed workspace");
    expect(screen.getByText("acme")).toBeInTheDocument();
    expect(screen.getByText("acme-2")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(ANY_UUID);
  });

  it("says so when there are no workspaces, or no computers", async () => {
    script({ reads: [listing()] });
    show();
    expect(
      await screen.findByText("You are not a member of any workspace yet.")
    ).toBeInTheDocument();
    cleanup();

    script({ reads: [listing(workspace({ devices: [] }))] });
    show();
    expect(
      await screen.findByText(/None of your computers is signed in/)
    ).toBeInTheDocument();
  });

  it("scrolls to itself only when the email's link brought the user here", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    script({ reads: [listing(LIVE)] });
    show();
    await card();
    expect(scrolled).not.toHaveBeenCalled();
    cleanup();

    fx.search = "section=workspaces";
    show();
    await card();
    expect(scrolled).toHaveBeenCalledTimes(1);
  });
});

describe("each computer", () => {
  it.each([
    [{ bound: true, bindable: true }, "Connected"],
    [{ connected: true, bindable: true }, "Connected"],
    [{ paired: false }, "Not signed in to your account"],
    [{ paired: false, bound: true }, "Connected"],
    [{ bindable: true }, "Allowed, not connected yet"],
    [
      { bindable: true, autobind: "off" },
      "Automatic connection is off on this computer",
    ],
    [{ unbound_reason: "operator_unbind" }, "Removed by an operator"],
    [{ unbound_reason: "owner_declined" }, "Declined on that computer"],
    [{ unbound_reason: "owner_withdrew" }, "You turned this workspace off"],
    [{ unbound_reason: "something_new" }, "Disconnected, reason unknown"],
    [{ bindable: false }, "Not connected, reason unknown"],
    [
      { bindable: true, autobind: "something_new" },
      "Not connected, reason unknown",
    ],
  ])("%o reads as %s", async (over, text) => {
    script({
      reads: [
        listing(
          workspace({ state: "live", devices: [device("studio", over)] })
        ),
      ],
    });
    show();
    const row = within(await card())
      .getByText("studio")
      .closest("li")!;
    expect(row.textContent).toBe(`studio${text}`);
  });
});

describe("a list that could not be read", () => {
  it("a 401 does not claim the sign-in expired", async () => {
    script({ reads: [json({ error: "invalid operator token" }, 401)] });
    show();
    expect(
      await screen.findByText(/sign-in could not be confirmed/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/expired/)).toBeNull();
  });

  it.each<[string, Scripted]>([
    ["a typed refusal", json({ error: "account_consent_unavailable" }, 503)],
    ["a route that is not there", json({ error: "NOT_FOUND" }, 404)],
    ["a page instead of an answer", new Response("<html>")],
    ["an answer without the list", json({})],
    ["a workspace without its computers", json({ tenants: [{ slug: "a" }] })],
    ["no network", new TypeError("Failed to fetch")],
  ])("%s is unknown, with a retry that works", async (_label, answer) => {
    script({ reads: [answer, listing(LIVE)] });
    show();
    expect(
      await screen.findByText("We can't show your workspaces right now")
    ).toBeInTheDocument();
    expect(screen.queryByText(/not connected|not a member|signed in to/i)).toBe(
      null
    );

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await card();
    expect(screen.queryByText(/can't show/)).toBeNull();
  });
});

describe("accepting", () => {
  it("says what a yes does, saves it once, and shows the result", async () => {
    let finish!: (r: Response) => void;
    script({
      reads: [listing(workspace()), listing(LIVE)],
      writes: [new Promise((resolve) => (finish = resolve))],
    });
    show();
    expect((await card()).textContent).toContain(
      "lets its team see all your computers, now and later, and run work on them"
    );
    await accept();

    expect(await busyButton("Saving…")).toBeDisabled();
    finish(
      json({
        tenant_id: ACME,
        state: "live",
        unbound_device_ids: [],
        still_home_device_ids: [],
      })
    );

    expect(await screen.findByText("In use")).toBeInTheDocument();
    expect(puts()).toHaveLength(1);
    const [url, init] = puts()[0]!;
    expect(url).toBe(`/api/v1/operations/coord/me/tenant-consents/${ACME}`);
    expect(JSON.parse(init.body)).toEqual({ accepted: true });
  });

  it("asks first, naming the workspace, and Cancel sends nothing", async () => {
    script({ reads: [listing(workspace())] });
    show();
    fireEvent.click(await acceptButton());
    const dialog = await screen.findByRole("alertdialog", {
      name: "Use Acme Ops (acme) on all your computers?",
    });
    expect(dialog.textContent).toMatch(/see all your computers and run work/);
    expect(puts()).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(puts()).toHaveLength(0);
    expect(document.activeElement).toBe(await card());
  });

  it.each(["lapsed", "withdrawn"])("asks first for a %s one too", async (s) => {
    script({ reads: [listing(workspace({ state: s }))] });
    show();
    fireEvent.click(await acceptButton());
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
  });

  it("applies to the workspace it asked about, whatever the list does", async () => {
    // Read again while the dialog is open: a stranger's workspace now carries
    // the name, and sorts where the first one was.
    const other = workspace({ tenant_id: HOME, slug: "acme-2" });
    script({
      reads: [
        listing(workspace()),
        listing(other, workspace({ display_name: "Zed" })),
        listing(other),
      ],
      writes: [json({ error: "tenant_membership_required" }, 403)],
    });
    const { client } = show();
    fireEvent.click(await acceptButton());
    await screen.findByRole("alertdialog");
    await readAgain(client);
    expect(screen.getByText("acme-2")).toBeInTheDocument();
    expect(
      screen.getByRole("alertdialog", {
        name: "Use Acme Ops (acme) on all your computers?",
      })
    ).toBeInTheDocument();
    fireEvent.click(await confirmButton());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]![0]).toMatch(new RegExp(`${ACME}$`));
  });

  it("is not done by a click a script made", async () => {
    fx.synthetic = true;
    script({ reads: [listing(workspace())] });
    show();
    await accept();
    await waitFor(() => expect(fx.toast).toHaveBeenCalledTimes(1));
    expect(puts()).toHaveLength(0);
  });

  it("a workspace that needs a role offers no yes, only what to do", async () => {
    script({
      reads: [listing(workspace({ state: "membership_start_unknown" }))],
    });
    show();
    const row = await card();
    expect(row.textContent).toContain("Ask one of its administrators");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("a state this page does not know offers nothing and says so", async () => {
    script({ reads: [listing(workspace({ state: "something_new" }))] });
    show();
    const row = await card();
    expect(within(row).getByText("Unknown")).toBeInTheDocument();
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it.each([
    [403, "tenant_membership_required", "You are no longer a member"],
    [403, "account_credential_required", "sign in again as yourself"],
    [409, "membership_start_unknown", "You have no role in this workspace yet"],
    [409, "membership_changed", "changed at the same moment"],
    // Typed by the service as a failure before it saves anything.
    [503, "account_consent_unavailable", "could not be saved"],
    [401, "invalid operator token", "sign-in could not be confirmed"],
  ])("a refusal %i %s says nothing changed", async (status, code, why) => {
    script({
      reads: [listing(workspace())],
      writes: [json({ error: code }, status)],
    });
    show();
    await accept();
    const said = await screen.findByText(/^Nothing was changed\./);
    expect(said.textContent).toContain(why);
    await waitFor(async () => expect(await acceptButton()).toBeEnabled());
    expect(screen.queryByText("In use")).toBeNull();
  });
});

describe("what an accept says it covers", () => {
  const SAVED = {
    tenant_id: ACME,
    state: "live",
    unbound_device_ids: [],
    still_home_device_ids: [],
  };
  const live = (...devices: AccountWorkspaceDevice[]) =>
    workspace({ state: "live", devices });

  it.each([
    [
      "the allowed computers, and why others are left out",
      [
        device("studio", { bound: true, bindable: true }),
        device("laptop", { bindable: true }),
        device("mac", { unbound_reason: "operator_unbind" }),
        device("tv", { unbound_reason: "owner_declined" }),
        device("box", { bindable: true, autobind: "off" }),
      ],
      "Acme Ops is now allowed to use studio and laptop. Not included: mac (removed by an operator), tv (declined on that computer) and box (automatic connection is off on it).",
    ],
    [
      "that none is allowed",
      [device("mac", { unbound_reason: "operator_unbind" })],
      "Your choice was saved, but it covers none of your computers right now. Not included: mac (removed by an operator).",
    ],
    [
      "that there is no computer yet",
      [],
      "Acme Ops is now allowed to use your computers. None is signed in to your account yet. This will cover the ones you add.",
    ],
  ])("%s", async (_label, devices, text) => {
    // The first read differs, so a notice built from it would be wrong.
    script({
      reads: [listing(workspace()), listing(live(...devices))],
      writes: [json(SAVED)],
    });
    show();
    await accept();
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("does not guess when the list cannot be read again", async () => {
    script({
      reads: [listing(workspace()), new TypeError("Failed to fetch")],
      writes: [json(SAVED)],
    });
    show();
    await accept();
    expect(
      await screen.findByText(/was saved, but we could not read the list/)
    ).toBeInTheDocument();
  });

  it("looks for the connection for a few minutes, then stops", async () => {
    script({
      reads: [
        listing(workspace()),
        listing(live(device("laptop", { bindable: true }))),
      ],
      writes: [json(SAVED)],
    });
    show();
    await accept();
    await screen.findByText(/is now allowed to use laptop/);
    const before = gets();
    await pass(61_000);
    expect(gets()).toBe(before + 2);
    await pass(5 * 60_000);
    const after = gets();
    expect(after).toBeLessThanOrEqual(before + 7);
    await pass(30 * 60_000);
    expect(gets()).toBe(after);
  });

  it("does not look again on its own when nothing was accepted here", async () => {
    script({ reads: [listing(LIVE)] });
    show();
    await card();
    await pass(5 * 60_000);
    expect(gets()).toBe(1);
  });
});

describe("while a choice is under way", () => {
  // jsdom runs no animation, so Radix would remove a closing dialog at once.
  // Naming one per state keeps it, as a browser does until the fade is over.
  const fade = () => {
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) =>
      Object.defineProperty(real(el, pseudo), "animationName", {
        configurable: true,
        get: () => el.getAttribute("data-state") ?? "none",
      })
    );
  };
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [true, workspace(), LIVE],
    [false, LIVE, workspace({ state: "withdrawn" })],
  ])(
    "a dialog keeps its text while it fades out (accepting: %s)",
    async (accepted, before, after) => {
      fade();
      script({
        reads: [listing(before), listing(after)],
        writes: [
          json({
            tenant_id: ACME,
            state: after.state,
            unbound_device_ids: [],
            still_home_device_ids: [],
          }),
        ],
      });
      show();
      fireEvent.click(await (accepted ? acceptButton() : stopButton()));
      const dialog = await screen.findByRole("alertdialog");
      const text = dialog.textContent;
      expect(text).toContain("Acme Ops (acme)");
      fireEvent.click(await confirmButton(accepted ? undefined : "Stop using"));
      expect(dialog).toHaveAttribute("data-state", "closed");
      expect(dialog.textContent).toBe(text);
      await screen.findByText(accepted ? /now allowed/ : /not allowed to use/);
      expect(dialog).toBeInTheDocument();
      expect(dialog.textContent).toBe(text);
    }
  );

  it.each([
    [true, workspace(), "Saving…"],
    [false, LIVE, "Disconnecting…"],
  ])(
    "says it is checking once the request is answered (accepting: %s)",
    async (accepted, before, sending) => {
      let answer!: (r: Response) => void;
      script({
        reads: [listing(before), new Promise<Response>(() => {})],
        writes: [new Promise((resolve) => (answer = resolve))],
      });
      show();
      await (accepted ? accept() : withdraw());
      const button = await busyButton(sending);
      expect(button).toHaveTextContent(sending);
      answer(
        json({
          tenant_id: ACME,
          state: accepted ? "live" : "withdrawn",
          unbound_device_ids: [],
          still_home_device_ids: [],
        })
      );
      await waitFor(() => expect(button).toHaveTextContent("Checking…"));
      expect(button).toBeDisabled();
    }
  );
});

describe("a result", () => {
  const refused = () => json({ error: "tenant_membership_required" }, 403);

  it("still shows, by name, when the workspace has left the list", async () => {
    script({
      reads: [listing(workspace()), listing()],
      writes: [refused()],
    });
    show();
    await accept();
    const said = await screen.findByText(
      "Acme Ops (acme): Nothing was changed. You are no longer a member of this workspace."
    );
    expect(screen.queryByRole("listitem")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement?.contains(said)).toBe(true)
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  it("goes for good once the workspace it was about has changed", async () => {
    script({
      reads: [
        listing(workspace()),
        listing(workspace()),
        listing(LIVE),
        listing(workspace()),
      ],
      writes: [json({ error: "membership_changed" }, 409)],
    });
    const { client } = show();
    await accept();
    await screen.findByText(/^Nothing was changed\./);
    await readAgain(client);
    await screen.findByText("In use");
    expect(screen.queryByText(/^Nothing was changed\./)).toBeNull();
    await readAgain(client);
    await acceptButton();
    expect(screen.queryByText(/^Nothing was changed\./)).toBeNull();
  });

  it("stays while a new read finds the same", async () => {
    script({
      reads: [listing(workspace())],
      writes: [json({ error: "membership_changed" }, 409)],
    });
    const { client } = show();
    await accept();
    await screen.findByText(/^Nothing was changed\./);
    await readAgain(client);
    expect(screen.getByText(/^Nothing was changed\./)).toBeInTheDocument();
  });

  it("takes the focus to its workspace, wherever the list put it", async () => {
    const other = workspace({ tenant_id: HOME, slug: "b", display_name: "B" });
    script({
      reads: [listing(workspace(), other), listing(LIVE, other)],
      writes: [
        json({
          tenant_id: ACME,
          state: "live",
          unbound_device_ids: [],
          still_home_device_ids: [],
        }),
      ],
    });
    show();
    await accept();
    await screen.findByText(/is now allowed to use/);
    await waitFor(async () =>
      expect(document.activeElement).toBe(await card())
    );
  });

  it("leaves the focus alone when the user has moved on", async () => {
    let finish!: (r: Response) => void;
    script({
      reads: [listing(workspace())],
      writes: [new Promise((resolve) => (finish = resolve))],
    });
    show();
    const elsewhere = document.body.appendChild(
      document.createElement("input")
    );
    await accept();
    await waitFor(() => expect(puts()).toHaveLength(1));
    elsewhere.focus();
    finish(refused());
    await screen.findByText(/^Nothing was changed\./);
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });
});

describe("a workspace whose yes expired", () => {
  it.each([
    ["web", true],
    ["runner", true],
    ["backfill", false],
    ["tenant_create", false],
    [null, false],
  ])("accepted via %s: says the user accepted it: %s", async (via, own) => {
    script({
      reads: [listing(workspace({ state: "lapsed", accepted_via: via }))],
    });
    show();
    const text = (await card()).textContent;
    expect(/You accepted this before/.test(text!)).toBe(own);
    expect(text).toContain("your role in the workspace has changed since");
  });
});

describe("a choice whose answer was lost", () => {
  const LOST: [string, () => Scripted][] = [
    ["no answer", () => new TypeError("Failed to fetch")],
    [
      "an answer that says unknown",
      () => json({ error: "coord_answer_lost", outcome: "unknown" }, 504),
    ],
    [
      "a save that failed at the last step",
      () => json({ error: "account_consent_outcome_unknown" }, 503),
    ],
    ["a gateway page", () => new Response("<html>", { status: 502 })],
    ["a timeout in between", () => new Response("", { status: 408 })],
    ["a success nobody can read", () => new Response("<html>")],
    [
      "a success that is not a yes",
      () =>
        json({
          tenant_id: ACME,
          state: "lapsed",
          unbound_device_ids: [],
          still_home_device_ids: [],
        }),
    ],
  ];

  it.each(LOST)("%s: reads again and finds it saved", async (_l, answer) => {
    script({
      reads: [listing(workspace()), listing(LIVE)],
      writes: [answer()],
    });
    show();
    await accept();
    expect(
      await screen.findByText(/did not get an answer.*choice was saved/)
    ).toBeInTheDocument();
    expect(puts()).toHaveLength(1);
    expect(gets()).toBe(2);
  });

  it.each(LOST)(
    "%s: reads again and finds it not saved",
    async (_l, answer) => {
      script({ reads: [listing(workspace())], writes: [answer()] });
      show();
      await accept();
      await waitFor(() => expect(gets()).toBe(2));
      expect(screen.queryByText(/not saved so far/)).toBeNull();
      expect(await busyButton("Checking…")).toBeDisabled();
      await pass(7_100);
      expect(
        await screen.findByText(/did not get an answer.*not saved so far/)
      ).toBeInTheDocument();
      expect(gets()).toBe(4);
      expect(puts()).toHaveLength(1);
    }
  );

  it("finds a choice that was saved only after the first look", async () => {
    script({
      reads: [listing(workspace()), listing(workspace()), listing(LIVE)],
      writes: [new TypeError("Failed to fetch")],
    });
    show();
    await accept();
    await waitFor(() => expect(gets()).toBe(2));
    await pass(2_100);
    expect(
      await screen.findByText(/did not get an answer.*choice was saved/)
    ).toBeInTheDocument();
  });

  it("looks for the connection too when an accept turns out saved", async () => {
    const allowed = [device("laptop", { bindable: true })];
    script({
      reads: [
        listing(workspace()),
        listing(workspace({ state: "live", devices: allowed })),
      ],
      writes: [new TypeError("Failed to fetch")],
    });
    show();
    await accept();
    await screen.findByText(/choice was saved/);
    const before = gets();
    await pass(31_000);
    expect(gets()).toBe(before + 1);
  });

  it("does not guess when the workspace has left the list", async () => {
    script({
      reads: [listing(workspace()), listing()],
      writes: [new TypeError("Failed to fetch")],
    });
    show();
    await accept();
    await waitFor(() => expect(gets()).toBe(2));
    await pass(7_100);
    expect(
      await screen.findByText(
        /^Acme Ops \(acme\): .*no longer in your list, so we cannot tell/
      )
    ).toBeInTheDocument();
  });

  it("stays unknown when the second read fails too", async () => {
    script({
      reads: [listing(workspace()), new TypeError("Failed to fetch")],
      writes: [new TypeError("Failed to fetch")],
    });
    const { client } = show();
    await accept();
    await waitFor(() => expect(gets()).toBe(2));
    await pass(7_100);
    expect(
      await screen.findByText(/cannot tell whether your choice was saved/)
    ).toBeInTheDocument();
    expect(
      screen.getByText("This list may be out of date")
    ).toBeInTheDocument();

    // A list read since then answers it, whatever it says.
    script({ reads: [listing(workspace())] });
    await pass(10);
    await readAgain(client);
    expect(screen.queryByText(/cannot tell whether/)).toBeNull();
  });

  it("a withdraw is saved once the list shows the yes taken back", async () => {
    const at = "2026-12-01T10:00:00Z";
    script({
      reads: [
        listing({ ...LIVE, accepted_at: at }),
        listing(
          workspace({ state: "withdrawn", accepted_at: at, withdrawn_at: at })
        ),
      ],
      writes: [new TypeError("Failed to fetch")],
    });
    show();
    await withdraw();
    expect(await screen.findByText(/choice was saved/)).toBeInTheDocument();
    expect(gets()).toBe(2);
  });

  it("a withdraw is saved once the workspace has left the list", async () => {
    // It is listed until nothing of the user's is connected or allowed.
    script({
      reads: [listing(ENDED), listing()],
      writes: [new TypeError("Failed to fetch")],
    });
    show();
    await withdraw();
    expect(
      await screen.findByText(
        /^Acme Ops \(acme\): .*no longer connected to your computers\.$/
      )
    ).toBeInTheDocument();
    expect(gets()).toBe(2);
  });

  it("a withdraw is not called saved while an ended workspace is listed", async () => {
    script({
      reads: [listing({ ...ENDED, devices: [device("studio")] })],
      writes: [new TypeError("Failed to fetch")],
    });
    show();
    await withdraw();
    await waitFor(() => expect(gets()).toBe(2));
    await pass(7_100);
    expect(await screen.findByText(/not saved so far/)).toBeInTheDocument();
  });

  it("a withdraw is not called saved while an expired yes is on record", async () => {
    const lapsed = {
      state: "lapsed",
      accepted_at: "2026-12-01T10:00:00Z",
      devices: [device("studio")],
    };
    script({
      reads: [
        listing(
          workspace({
            ...lapsed,
            devices: [device("studio", { connected: true })],
          })
        ),
        listing(workspace(lapsed)),
      ],
      writes: [new TypeError("Failed to fetch")],
    });
    show();
    await withdraw();
    await waitFor(() => expect(gets()).toBe(2));
    await pass(7_100);
    expect(await screen.findByText(/not saved so far/)).toBeInTheDocument();
  });

  it.each([
    ["bound there", { bound: true }],
    ["homed there", { connected: true }],
  ])("a withdraw is not called saved while one is %s", async (_l, over) => {
    const handConnected = workspace({ devices: [device("studio", over)] });
    script({
      reads: [listing(handConnected)],
      writes: [new TypeError("Failed to fetch")],
    });
    show();
    await withdraw();
    await waitFor(() => expect(gets()).toBe(2));
    await pass(7_100);
    expect(await screen.findByText(/not saved so far/)).toBeInTheDocument();
  });

  it("a withdraw is not called saved when a computer disconnected some other way", async () => {
    // Never accepted, and no withdraw on record: coord did not get this one.
    script({
      reads: [
        listing(workspace({ devices: [device("studio", { bound: true })] })),
        listing(workspace()),
      ],
      writes: [new TypeError("Failed to fetch")],
    });
    show();
    await withdraw();
    await waitFor(() => expect(gets()).toBe(2));
    await pass(7_100);
    expect(await screen.findByText(/not saved so far/)).toBeInTheDocument();
  });

  it("a withdraw is saved once it is on record with no earlier yes", async () => {
    const at = "2026-12-02T09:00:00Z";
    script({
      reads: [
        listing(workspace({ devices: [device("studio", { bound: true })] })),
        // Coord dates both the same when there never was a yes.
        listing(
          workspace({ state: "withdrawn", accepted_at: at, withdrawn_at: at })
        ),
      ],
      writes: [new TypeError("Failed to fetch")],
    });
    show();
    await withdraw();
    expect(await screen.findByText(/choice was saved/)).toBeInTheDocument();
  });
});

describe("withdrawing", () => {
  const written = (over: object = {}) =>
    json({
      tenant_id: ACME,
      state: "withdrawn",
      unbound_device_ids: ["id-studio", "id-laptop"],
      still_home_device_ids: [],
      ...over,
    });

  it("lists exactly the computers that will disconnect, and can be cancelled", async () => {
    script({ reads: [listing(LIVE)] });
    show();
    fireEvent.click(await stopButton());
    const dialog = await screen.findByRole("alertdialog", {
      name: "Stop using Acme Ops (acme) on your computers?",
    });
    expect(dialog.textContent).toContain("These 2 computers will disconnect:");
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    ).toEqual(["studio", "laptop"]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(puts()).toHaveLength(0);
  });

  it("reports what disconnected and offers the way back", async () => {
    script({
      reads: [listing(LIVE), listing(workspace({ state: "withdrawn" }))],
      writes: [written()],
    });
    show();
    await withdraw();
    expect(
      await screen.findByText(
        /Disconnected: studio and laptop\. Access already given .* 4 hours/
      )
    ).toBeInTheDocument();
    expect(JSON.parse(puts()[0]![1].body)).toEqual({ accepted: false });
    expect(await screen.findByText("Not in use")).toBeInTheDocument();
    expect(await acceptButton()).toBeEnabled();
  });

  it("names a computer that is still listed there, and never prints an id", async () => {
    script({
      reads: [listing(LIVE), listing(workspace({ state: "withdrawn" }))],
      writes: [
        written({
          unbound_device_ids: ["id-studio", HOME],
          still_home_device_ids: ["id-studio"],
        }),
      ],
    });
    const { container } = show();
    await withdraw();
    const said = await screen.findByText(/Still listed in Acme Ops: studio/);
    expect(said.textContent).toContain(
      "Disconnected: studio, laptop and 1 other computer."
    );
    expect(container.textContent).not.toMatch(ANY_UUID);
  });

  it("does not say none was connected when one is still listed there", async () => {
    script({
      reads: [listing(ENDED), listing()],
      writes: [
        written({
          state: "membership_ended",
          unbound_device_ids: [],
          still_home_device_ids: ["id-studio"],
        }),
      ],
    });
    show();
    await withdraw();
    const said = await screen.findByText(/Still listed in Acme Ops: studio/);
    expect(said.textContent).toContain("Disconnected: studio.");
  });

  it("names a computer that was connected through its home alone", async () => {
    const homed = workspace({
      devices: [device("studio", { connected: true }), device("spare")],
    });
    script({
      reads: [listing(homed), listing(workspace())],
      writes: [
        written({ state: "awaiting_acceptance", unbound_device_ids: [] }),
      ],
    });
    show();
    await withdraw();
    expect(
      await screen.findByText(/Disconnected: studio\. /)
    ).toBeInTheDocument();
  });

  it("says a former member had nothing left to stop", async () => {
    script({
      reads: [listing(ENDED), listing()],
      writes: [json({ error: "tenant_membership_required" }, 403)],
    });
    show();
    await withdraw();
    expect(
      await screen.findByText(/There was nothing left to stop/)
    ).toBeInTheDocument();
  });

  it("the dialog follows a membership that ends while it is open", async () => {
    script({ reads: [listing(LIVE), listing(ENDED)] });
    const { client } = show();
    fireEvent.click(await stopButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("You stay a member");
    await readAgain(client);
    expect(dialog.textContent).toContain("You are no longer a member");
  });

  it("names a computer that connected while the dialog was open", async () => {
    const joined = {
      ...LIVE,
      devices: [device("studio"), device("late", { connected: true })],
    };
    script({
      reads: [listing(LIVE), listing(joined)],
      writes: [written({ unbound_device_ids: [] })],
    });
    const { client } = show();
    fireEvent.click(await stopButton());
    await screen.findByRole("alertdialog");
    await readAgain(client);
    fireEvent.click(await confirmButton("Stop using"));
    expect(
      await screen.findByText(/Disconnected: late\. /)
    ).toBeInTheDocument();
  });

  it("does not promise a way back at any time once it is off", async () => {
    script({
      reads: [
        listing(
          workspace({
            state: "withdrawn",
            devices: [device("studio", { bound: true })],
          })
        ),
      ],
    });
    show();
    fireEvent.click(await stopButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("while you have a role in it");
    expect(dialog.textContent).not.toContain("at any time");
  });

  describe("an invitation nothing is connected to", () => {
    const declineButton = () =>
      screen.findByRole("button", {
        name: "Keep off my computers: Acme Ops (acme)",
      });

    it.each([
      ["a new one", workspace()],
      ["one accepted before", workspace({ state: "lapsed" })],
      ["one with no computers yet", workspace({ devices: [] })],
    ])("can be turned down: %s", async (_l, before) => {
      script({
        reads: [
          listing(before),
          listing(
            workspace({
              state: "withdrawn",
              devices: before.devices.map((d) => ({
                ...d,
                unbound_reason: "owner_withdrew" as const,
              })),
            })
          ),
        ],
        writes: [written({ unbound_device_ids: [] })],
      });
      show();
      fireEvent.click(await declineButton());
      const dialog = await screen.findByRole("alertdialog", {
        name: "Keep Acme Ops (acme) off your computers?",
      });
      expect(dialog.textContent).not.toMatch(/stop using|disconnect|back on/i);
      fireEvent.click(await confirmButton("Keep it off"));
      expect(
        await screen.findByText(
          "Acme Ops is not allowed to use your computers. None of them was connected."
        )
      ).toBeInTheDocument();
      expect(JSON.parse(puts()[0]![1].body)).toEqual({ accepted: false });
      expect(await screen.findByText("Not in use")).toBeInTheDocument();
      expect(screen.queryByText(/waiting for you/i)).toBeNull();
      expect((await card()).textContent).not.toMatch(/disconnected/i);
      expect(await acceptButton()).toBeEnabled();
      expect(screen.queryByRole("button", { name: /^(Keep|Stop)/ })).toBeNull();
    });

    it("asks to stop instead once a computer connects while it asks", async () => {
      script({
        reads: [
          listing(workspace()),
          listing(
            workspace({ devices: [device("studio", { connected: true })] })
          ),
        ],
      });
      const { client } = show();
      fireEvent.click(await declineButton());
      const dialog = await screen.findByRole("alertdialog");
      await readAgain(client);
      expect(dialog.textContent).toContain("This computer will disconnect:");
      expect(await confirmButton("Stop using")).toBeInTheDocument();
    });
  });

  it("a refused withdraw says nothing changed and stays in use", async () => {
    script({
      reads: [listing(LIVE)],
      writes: [json({ error: "account_consent_unavailable" }, 503)],
    });
    show();
    await withdraw();
    expect(
      await screen.findByText(/^Nothing was changed\./)
    ).toBeInTheDocument();
    expect(screen.getByText("In use")).toBeInTheDocument();
  });
});

describe("a workspace the user is no longer a member of", () => {
  it("can be stopped, never accepted, and says what is still connected", async () => {
    script({ reads: [listing(ENDED)] });
    show();
    const row = await card();
    expect(within(row).getByText("No longer a member")).toBeInTheDocument();
    expect(row.textContent).toContain("still connected to your computers");
    expect(within(row).getAllByRole("button")).toHaveLength(1);

    fireEvent.click(await stopButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    ).toEqual(["studio"]);
    expect(dialog.textContent).not.toContain("You stay a member");
  });

  it("can take back a permission with no computer connected", async () => {
    script({ reads: [listing({ ...ENDED, devices: [] })] });
    show();
    expect((await card()).textContent).toContain(
      "your earlier permission is still on record"
    );
    expect(await stopButton()).toBeEnabled();
  });
});

describe("a computer connected without a yes in effect", () => {
  // Homed there, not bound: `connected` alone must be enough.
  const devices = [device("studio", { connected: true })];

  it.each([
    ["awaiting_acceptance", "Waiting for you", /already connected to/],
    ["lapsed", "Waiting for you", /already connected to/],
    [
      "withdrawn",
      "Off, but connected",
      /turned this off, but it is connected to/,
    ],
    ["membership_start_unknown", "Needs a role", /still connected to/],
    ["something_new", "Unknown", /can't tell/],
  ])("%s says so and can be stopped", async (state, badge, text) => {
    script({ reads: [listing(workspace({ state, devices }))] });
    show();
    const row = await card();
    expect(within(row).getByText(badge)).toBeInTheDocument();
    expect(row.textContent).toMatch(text);
    expect(await stopButton()).toBeEnabled();
  });

  it("with no role, the dialog does not promise a way back", async () => {
    script({
      reads: [
        listing(workspace({ state: "membership_start_unknown", devices })),
      ],
    });
    show();
    fireEvent.click(await stopButton());
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("administrators gives you one");
    expect(dialog.textContent).not.toContain("at any time");
  });

  it("is not watched for a connection it already has", async () => {
    const live = workspace({
      state: "live",
      devices: [device("studio", { connected: true, bindable: true })],
    });
    script({
      reads: [listing(workspace()), listing(live)],
      writes: [
        json({
          tenant_id: ACME,
          state: "live",
          unbound_device_ids: [],
          still_home_device_ids: [],
        }),
      ],
    });
    show();
    await accept();
    await screen.findByText(/now allowed/);
    const before = gets();
    await pass(31_000);
    expect(gets()).toBe(before);
  });
});

describe("a list this page cannot trust", () => {
  it.each(["accepted_at", "withdrawn_at"])(
    "a workspace without `%s` is unknown",
    async (field) => {
      script({
        reads: [json({ tenants: [{ ...workspace(), [field]: undefined }] })],
      });
      show();
      expect(
        await screen.findByText("We can't show your workspaces right now")
      ).toBeInTheDocument();
    }
  );

  it.each(["connected", "paired", "bound"])(
    "a computer without `%s` is unknown, not disconnected",
    async (field) => {
      const { [field]: _left, ...rest } = device("studio") as unknown as Record<
        string,
        unknown
      >;
      script({
        reads: [json({ tenants: [{ ...workspace(), devices: [rest] }] })],
      });
      show();
      expect(
        await screen.findByText("We can't show your workspaces right now")
      ).toBeInTheDocument();
    }
  );
});
