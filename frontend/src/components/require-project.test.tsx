/**
 * What a page behind the gate shows when no project is known, or when the
 * projects could not be read. The real gate, hook and service run here, over a
 * stand-in for the network.
 */

import { useState } from "react";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_CONNECTION_MESSAGE } from "@/services/http-client";
import { projectKeys } from "@/hooks/use-projects";

const network = vi.hoisted(() => ({ fetch: vi.fn() }));
const known = vi.hoisted(() => ({
  address: "",
  chosenLast: null as string | null,
  states: [] as { id: string }[],
}));

vi.mock("@/services/service-factory", async () => {
  const { HttpClient } = await import("@/services/http-client");
  const { ProjectService } = await import("@/services/project-service");
  const client = Object.create(HttpClient.prototype);
  client.fetch = network.fetch;
  return { projectService: new ProjectService(client) };
});
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(known.address),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({
    projectId: known.chosenLast,
    states: known.states,
  }),
}));

import { RequireProject } from "./require-project";

const PROJECT = {
  id: "project-1",
  name: "Book shop",
  configuration: {},
  owner_id: "7d1f2a34-5b6c-4d7e-8f90-a1b2c3d4e5f6",
  created_at: "2026-12-29T08:00:00Z",
  updated_at: "2026-12-29T08:00:00Z",
};

/** The next read of the projects ends like this. */
const answers = (projects: unknown[]) =>
  network.fetch.mockImplementationOnce(async () => Response.json(projects));
const refuses = (status: number) =>
  network.fetch.mockImplementationOnce(async () =>
    // HTTP/2 has no reason phrase, so the status is all there is to go by.
    Response.json({ error: "REFUSED" }, { status, statusText: "" })
  );
/** The next read waits until the test ends it. */
function waits() {
  let end: (answer: Response) => void = () => {};
  network.fetch.mockReturnValueOnce(
    new Promise<Response>((resolve) => (end = resolve))
  );
  return (answer: Response) => act(async () => end(answer));
}

function BehindTheGate() {
  const [note, setNote] = useState("");
  return (
    <>
      <h1>The page</h1>
      <input
        aria-label="Note"
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
    </>
  );
}

function open() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const ui = () => (
    <QueryClientProvider client={client}>
      <RequireProject pageName="Test Runs">
        <BehindTheGate />
      </RequireProject>
    </QueryClientProvider>
  );
  const shown = render(ui());
  return {
    ...shown,
    draw: () => shown.rerender(ui()),
    readAgain: () =>
      act(() => client.refetchQueries({ queryKey: projectKeys.lists() })),
  };
}

const page = () => screen.queryByRole("heading", { name: "The page" });
const tryAgain = () => screen.findByRole("button", { name: "Try again" });

beforeEach(() => {
  network.fetch.mockReset();
  known.address = "";
  known.chosenLast = null;
  known.states = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

const WAYS_TO_KNOW_A_PROJECT: [string, () => void][] = [
  ["the address names it", () => (known.address = "project=project-1")],
  ["it was chosen before", () => (known.chosenLast = "project-1")],
  ["data was imported", () => (known.states = [{ id: "state-1" }])],
];

describe("what the gate shows", () => {
  it("is a spinner while the projects are read for the first time", () => {
    waits();
    const { container } = open();

    expect(container.querySelector(".animate-spin")).toBeInTheDocument();
    expect(container).toHaveTextContent("");
  });

  it.each(WAYS_TO_KNOW_A_PROJECT)(
    "is the page at once when %s, and stays it when the read fails",
    async (_how, know) => {
      know();
      const end = waits();
      const { container } = open();

      expect(page()).toBeInTheDocument();
      expect(container.querySelector(".animate-spin")).toBeNull();
      await userEvent.type(screen.getByLabelText("Note"), "typed");

      await end(Response.json({ error: "REFUSED" }, { status: 500 }));
      expect(screen.getByLabelText("Note")).toHaveValue("typed");
    }
  );

  it('is "No projects yet" when the list was read and is empty', async () => {
    answers([]);
    open();

    expect(
      await screen.findByRole("heading", { name: "No projects yet" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Create First Project" })
    ).toHaveAttribute("href", "/tools/visual-automation");
    expect(page()).not.toBeInTheDocument();
  });

  it.each(WAYS_TO_KNOW_A_PROJECT)(
    "is the page when %s, and the projects could not be read",
    async (_how, know) => {
      know();
      refuses(500);
      open();

      expect(
        await screen.findByRole("heading", { name: "The page" })
      ).toBeInTheDocument();
      expect(screen.queryByText(/projects/)).not.toBeInTheDocument();
    }
  );

  it.each(WAYS_TO_KNOW_A_PROJECT)(
    "is the page when %s, and the projects were read",
    async (_how, know) => {
      know();
      answers([PROJECT]);
      open();

      expect(
        await screen.findByRole("heading", { name: "The page" })
      ).toBeInTheDocument();
    }
  );

  it('says that the projects could not be loaded instead of "No projects yet"', async () => {
    refuses(500);
    open();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load your projects."
    );
    expect(await tryAgain()).toBeInTheDocument();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
    expect(page()).not.toBeInTheDocument();
  });

  it('is "No project selected" when the list was read and none is known', async () => {
    answers([PROJECT]);
    open();

    expect(
      await screen.findByRole("heading", { name: "No project selected" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Select or create a project under Visual Automation to access Test Runs"
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Choose a Project" })
    ).toHaveAttribute("href", "/tools/visual-automation");
    expect(page()).not.toBeInTheDocument();
  });
});

describe("a page behind the gate keeps what was typed into it", () => {
  beforeEach(() => {
    known.address = "project=project-1";
  });

  it.each([
    ["the list is read again and that fails", () => answers([PROJECT])],
    ["a list that was never read fails again", () => refuses(500)],
  ])("when %s", async (_when, firstRead) => {
    firstRead();
    const { readAgain } = open();
    await userEvent.type(await screen.findByLabelText("Note"), "half a senten");

    const end = waits();
    const read = readAgain();
    await waitFor(() => expect(network.fetch).toHaveBeenCalledTimes(2));
    await userEvent.type(screen.getByLabelText("Note"), "ce");
    await end(Response.json({ error: "REFUSED" }, { status: 500 }));
    await read;
    // React Query tells the gate of the failure in a task of its own.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(screen.getByLabelText("Note")).toHaveValue("half a sentence");
  });
});

describe("the cause", () => {
  it.each([
    [401, "Your session has expired. Sign in again to see it."],
    [403, "Your account isn't allowed to see the list of projects."],
    [
      500,
      "The service that holds this information isn't responding right now. Try again in a few minutes.",
    ],
  ])("of a %i is named", async (status, cause) => {
    refuses(status);
    open();

    expect(await screen.findByText(cause)).toBeVisible();
    // The raw error is there for whoever is asked for help, folded away.
    expect(screen.getByText(/^GET .* failed: /)).not.toBeVisible();
  });

  it("of a missing connection is named, and the list reads itself when it is back", async () => {
    onlineManager.setOnline(false);
    network.fetch.mockRejectedValueOnce(new Error(NO_CONNECTION_MESSAGE));
    open();

    expect(
      await screen.findByText(/^This device has no internet connection/)
    ).toBeVisible();

    answers([]);
    act(() => onlineManager.setOnline(true));

    expect(
      await screen.findByRole("heading", { name: "No projects yet" })
    ).toBeInTheDocument();
  });
});

describe('"Try again"', () => {
  it("asks once when it is pressed twice, and keeps the focus and the cause", async () => {
    refuses(500);
    open();
    const button = await tryAgain();
    const end = waits();

    await userEvent.click(button);
    expect(
      await screen.findByRole("button", { name: "Trying again…" })
    ).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(button);
    await userEvent.keyboard("{Enter}");

    expect(network.fetch).toHaveBeenCalledTimes(2);
    expect(button).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent(/isn't responding/);

    await end(Response.json({ error: "REFUSED" }, { status: 403 }));

    expect(await tryAgain()).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent(/isn't allowed/);
  });

  it.each([
    ["No projects yet", []],
    ["No project selected", [PROJECT]],
  ])(
    'moves the focus to "%s" when that has come',
    async (heading, projects) => {
      refuses(500);
      open();
      answers(projects);

      await userEvent.click(await tryAgain());

      const come = await screen.findByRole("heading", { name: heading });
      await waitFor(() => expect(come).toHaveFocus());
    }
  );

  it("moves the focus to the start of the page that has come", async () => {
    refuses(500);
    const { draw } = open();
    const end = waits();
    await userEvent.click(await tryAgain());

    known.chosenLast = "project-1";
    draw();
    await end(Response.json([PROJECT]));

    await waitFor(() => expect(document.body).not.toHaveFocus());
    expect(document.activeElement).toHaveTextContent("Test Runs");
    await userEvent.tab();
    expect(screen.getByLabelText("Note")).toHaveFocus();
  });

  it("leaves the focus where the reader has moved it meanwhile", async () => {
    refuses(500);
    open();
    const elsewhere = document.body.appendChild(
      document.createElement("button")
    );
    const end = waits();
    await userEvent.click(await tryAgain());
    elsewhere.focus();

    await end(Response.json([]));
    await screen.findByRole("heading", { name: "No projects yet" });
    await act(async () => {});

    expect(elsewhere).toHaveFocus();
    elsewhere.remove();
  });
});
