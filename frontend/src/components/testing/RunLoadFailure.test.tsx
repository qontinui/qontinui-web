import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRef, useRef } from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import {
  NO_CONNECTION_MESSAGE,
  REQUEST_TIMEOUT_MESSAGE,
} from "@/services/http-client";

const service = vi.hoisted(() => ({ getTestRunOverview: vi.fn() }));
vi.mock("@/services/service-factory", () => ({ testingService: service }));

import { useTestRunOverview } from "@/hooks/useTesting";

import { RunLoadFailure } from "./RunLoadFailure";

const RUN_ID = "7d1f2a34-5b6c-4d7e-8f90-a1b2c3d4e5f6";
const NOT_FOUND =
  "The link may be wrong, the run may have been deleted, or its project may not be shared with you.";

/** What the HTTP client throws for an answer that is no success. */
const refused = (status: number, id = RUN_ID) =>
  new Error(
    `GET /api/v1/execution/runs/${id} failed: ${status} - {"error":"REFUSED"}`
  );

/** Where the focus goes is tried with a page, below. */
const nowhere = createRef<HTMLElement>();

const failedRead = (failure: Error | null, isRetrying = false) => ({
  failure,
  isRetrying,
  retry: vi.fn(),
});

describe("a run that was not found", () => {
  it.each([
    ["the API has no such run", refused(404), RUN_ID],
    ["the address holds no run id", refused(422, "latest"), "latest"],
    // Whatever the reason of this failure, no read can find it.
    [
      "the address holds no run id and no answer came",
      new Error(NO_CONNECTION_MESSAGE),
      "latest",
    ],
  ])("is called that when %s", (_cause, failure, runId) => {
    render(
      <RunLoadFailure
        what="this run"
        runIds={[runId]}
        focusAfterwards={nowhere}
        read={failedRead(failure)}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      `This run was not found. ${NOT_FOUND}`
    );
    // Reading it again finds it no better.
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("leads back to the runs where the page has no way back of its own", () => {
    render(
      <RunLoadFailure
        what="this run"
        runIds={[RUN_ID]}
        runsHref="/projects/project-1/testing"
        focusAfterwards={nowhere}
        read={failedRead(refused(404))}
      />
    );

    expect(
      screen.getByRole("link", { name: "Back to the runs" })
    ).toHaveAttribute("href", "/projects/project-1/testing");
  });

  it.each([
    ["the API has no such run", refused(404), RUN_ID],
    ["one id is no run id", refused(422, "latest"), "latest"],
  ])("is one of the two in a comparison when %s", (_cause, failure, other) => {
    render(
      <RunLoadFailure
        what="one of the two runs"
        runIds={[RUN_ID, other]}
        focusAfterwards={nowhere}
        read={failedRead(failure)}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      `One of the two runs was not found. ${NOT_FOUND}`
    );
  });
});

describe("a run that could not be loaded", () => {
  it.each([
    [refused(401), "Your session has expired. Sign in again to see it."],
    [
      refused(403),
      "Your account doesn't have access to this project's information.",
    ],
    [
      refused(422),
      "The service refused the request. This is a fault in Qontinui, not in your data.",
    ],
    [
      refused(500),
      "The service that holds this information isn't responding right now. Try again in a few minutes.",
    ],
    [
      new Error(NO_CONNECTION_MESSAGE),
      "This device has no internet connection. Check the connection, then try again.",
    ],
    [
      new Error(REQUEST_TIMEOUT_MESSAGE),
      "The service took too long to answer. It may be starting up. Try again in a minute.",
    ],
  ])("names the cause of %s", (failure, cause) => {
    render(
      <RunLoadFailure
        what="this run"
        runIds={[RUN_ID]}
        focusAfterwards={nowhere}
        read={failedRead(failure)}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn’t load this run."
    );
    expect(screen.getByText(cause)).toBeVisible();
    // The raw error is there for whoever is asked for help, folded away.
    expect(screen.getByText(failure.message)).not.toBeVisible();
  });

  it("is one of the two in a comparison", () => {
    render(
      <RunLoadFailure
        what="one of the two runs"
        runIds={[RUN_ID, RUN_ID]}
        focusAfterwards={nowhere}
        read={failedRead(refused(500))}
      />
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn’t load one of the two runs."
    );
  });
});

describe("a list that could not be loaded", () => {
  it.each(["the steps", "the deficiencies"] as const)(
    "says so for %s, also where the API answers 404",
    (what) => {
      render(
        <RunLoadFailure
          what={what}
          focusAfterwards={nowhere}
          read={failedRead(refused(404))}
        />
      );

      // Not an alert: the run stands on the page, and two lists may fail.
      expect(screen.getByRole("status")).toHaveTextContent(
        `Couldn’t load ${what}.`
      );
      expect(screen.queryByText(/not found/)).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Try again" })
      ).toBeInTheDocument();
    }
  );
});

describe("trying again", () => {
  it("reads once for each press", async () => {
    const read = failedRead(refused(500));
    render(
      <RunLoadFailure
        what="this run"
        runIds={[RUN_ID]}
        focusAfterwards={nowhere}
        read={read}
      />
    );

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(read.retry).toHaveBeenCalledTimes(1);
  });

  it("cannot be pressed while the read runs, and the cause stays", async () => {
    const read = failedRead(refused(500), true);
    render(
      <RunLoadFailure
        what="this run"
        runIds={[RUN_ID]}
        focusAfterwards={nowhere}
        read={read}
      />
    );

    const button = screen.getByRole("button", { name: "Trying again…" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(button);

    expect(read.retry).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/isn't responding/);
  });

  it("does not send a page back to Loading…, and ends at the name of the run", async () => {
    function RunPage() {
      const run = useTestRunOverview(RUN_ID);
      const nameRef = useRef<HTMLHeadingElement>(null);
      if (run.isLoading) return <p>Loading…</p>;
      return (
        <>
          <RunLoadFailure
            what="this run"
            runIds={[RUN_ID]}
            read={run}
            focusAfterwards={nameRef}
          />
          {run.data && <h1 ref={nameRef}>{run.data.workflow_name}</h1>}
        </>
      );
    }
    let answer: (run: { workflow_name: string }) => void = () => {};
    service.getTestRunOverview
      .mockRejectedValueOnce(refused(500))
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <RunPage />
      </QueryClientProvider>
    );
    expect(screen.getByText("Loading…")).toBeInTheDocument();

    await userEvent.click(
      await screen.findByRole("button", { name: "Try again" })
    );

    expect(
      await screen.findByRole("button", { name: "Trying again…" })
    ).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent(/isn't responding/);
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();

    await act(async () => answer({ workflow_name: "Order a book" }));

    expect(
      await screen.findByRole("heading", { name: "Order a book" })
    ).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

it("shows nothing while there is no failure", () => {
  const { container } = render(
    <RunLoadFailure
      what="the steps"
      focusAfterwards={nowhere}
      read={failedRead(null)}
    />
  );

  expect(container).toBeEmptyDOMElement();
});
