import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/** /settings/repos over the real API module; only the transport is stubbed. */

const fetchMock = vi.fn();
const toastError = vi.fn();

vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: (...a: unknown[]) => toastError(...a),
  },
}));

// The confirm is a `DestructiveButton`, which refuses untrusted clicks, and jsdom
// cannot produce a trusted one. `destructive-button.test.tsx` pins that gate.
vi.mock("@/components/ui/destructive-button", () => ({
  DestructiveButton: (props: Record<string, unknown>) => (
    <button type="button" {...props} />
  ),
}));

import ReposSettingsPage from "./page";

const EMPTY = /No repositories registered yet/;

function row(over: Record<string, unknown> = {}) {
  return {
    repo: "acme/web",
    mirror_state: "synced",
    mirror: null,
    last_reconciled_at: null,
    created_at: null,
    owner_source: "registration",
    ...over,
  };
}

function answer(body: unknown, status = 200) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status })
  );
}

afterEach(() => {
  fetchMock.mockReset();
  toastError.mockReset();
});

describe("/settings/repos — the list", () => {
  it("shows each repo with its mirror status, tone and reason", async () => {
    answer({
      repos: [
        row(),
        row({
          repo: "acme/stale",
          mirror_state: "stale",
          mirror: { fetch_error: "fatal: no access" },
        }),
        row({ repo: "acme/gone", mirror_state: "deleted" }),
      ],
    });
    render(<ReposSettingsPage />);
    expect(await screen.findByText("synced")).toHaveClass("bg-success");
    expect(screen.getByText("stale")).toHaveClass("bg-warning");
    expect(screen.getByText("stale")).toHaveAttribute(
      "title",
      "fatal: no access"
    );
    expect(screen.getByText("deleted")).toHaveClass("bg-destructive");
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it("says there are none only when the backend answered none", async () => {
    answer({ repos: [] });
    render(<ReposSettingsPage />);
    expect(await screen.findByText(EMPTY)).toBeInTheDocument();
    expect(screen.queryByTestId("settings-repos-load-error")).toBeNull();
  });

  it.each([
    [
      "a 502",
      { detail: "coord /coord/canonical-repos could not be read" },
      502,
    ],
    ["coord's own shape", { canonical_repos: [] }, 200],
    ["a raw mirror bag", { repos: [row({ mirror_state: {} })] }, 200],
  ])(
    "shows a failed read, not an empty list, for %s",
    async (_, body, status) => {
      answer(body, status);
      render(<ReposSettingsPage />);
      const panel = await screen.findByTestId("settings-repos-load-error");
      expect(panel).toHaveTextContent(
        "Couldn't load this tenant's repositories"
      );
      expect(screen.queryByText(EMPTY)).toBeNull();

      answer({ repos: [row()] });
      await userEvent.click(within(panel).getByRole("button"));
      expect(await screen.findByText("acme/web")).toBeInTheDocument();
      expect(screen.queryByTestId("settings-repos-load-error")).toBeNull();
    }
  );
});

describe("/settings/repos — Remove", () => {
  async function openDialog(over: Record<string, unknown>) {
    answer({ repos: [row(over)] });
    render(<ReposSettingsPage />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove acme/web" })
    );
    return screen.findByRole("alertdialog");
  }

  it.each([
    [
      "registration",
      "Its registry entry is this tenant's, so it is deleted too, and coord stops serving acme/web.",
    ],
    [
      "tenant_repos",
      "Its registry entry carries no tenant and is shared by every tenant. If another tenant has acme/web enrolled, the entry stays and coord keeps serving it. Otherwise the entry is deleted, and coord stops serving acme/web for every tenant.",
    ],
    [
      "from-a-newer-backend",
      "Whether its registry entry is deleted too is unknown: the list did not say whose entry it is.",
    ],
  ])("says what it deletes for %s", async (owner_source, registry) => {
    const dialog = await openDialog({ owner_source });
    expect(dialog).toHaveTextContent(
      "This un-enrolls acme/web from coordination for this tenant: its enrollment and repo profile, if it has them, are deleted."
    );
    expect(dialog).toHaveTextContent(registry);
    expect(dialog).toHaveTextContent(
      "Adding the repo here again registers it but does not re-enroll it."
    );
    expect(dialog).not.toHaveTextContent("re-add it later");
  });

  it("sends the DELETE and re-reads the list", async () => {
    const dialog = await openDialog({});
    answer({});
    answer({ repos: [] });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove" })
    );
    expect(await screen.findByText(EMPTY)).toBeInTheDocument();
    expect(fetchMock.mock.calls[1]).toEqual([
      "/api/v1/operations/repos?repo=acme%2Fweb",
      { method: "DELETE", idempotent: true },
    ]);
  });

  it("says why a Remove was refused, and keeps the list", async () => {
    const dialog = await openDialog({});
    answer({ detail: "only a strategy admin may remove a repo" }, 403);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove" })
    );
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(toastError.mock.calls[0]![0]).toBe(
      "Failed to remove acme/web: only a strategy admin may remove a repo"
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
