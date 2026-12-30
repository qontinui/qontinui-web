/**
 * When a screen reader hears a failure again. It reads an alert out when the
 * alert comes into the page, so a new node is a new announcement.
 */

import { useRef } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useQueryRead } from "@/hooks/use-query-read";

import { LoadFailureWithRetry } from "./LoadFailureWithRetry";

const answer = vi.fn<() => Promise<string>>();

function Page() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const read = useQueryRead(useQuery({ queryKey: ["it"], queryFn: answer }));
  return (
    <>
      <h1 ref={headingRef}>The page</h1>
      <LoadFailureWithRetry
        what="it"
        read={read}
        focusAfterwards={headingRef}
      />
    </>
  );
}

async function open() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>
  );
  await screen.findByRole("alert");
  return {
    /** A read that nobody pressed for, as from a timer. */
    readByItself: async () => {
      const reads = answer.mock.calls.length;
      await act(() => client.refetchQueries());
      expect(answer).toHaveBeenCalledTimes(reads + 1);
      await screen.findByRole("button", { name: "Try again" });
    },
  };
}

beforeEach(() => {
  answer.mockReset();
  answer.mockImplementation(async () => {
    throw new Error("The same cause");
  });
});

describe("the failure is announced", () => {
  it("again when a pressed read fails the same way, and the focus stays", async () => {
    await open();
    const before = screen.getByRole("alert");
    const button = screen.getByRole("button", { name: "Try again" });
    let fail: (cause: Error) => void = () => {};
    answer.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));

    await userEvent.click(button);
    await screen.findByRole("button", { name: "Trying again…" });
    expect(screen.getByRole("alert")).toBe(before);

    await act(async () => fail(new Error("The same cause")));

    await waitFor(() => expect(screen.getByRole("alert")).not.toBe(before));
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Something went wrong while loading it/
    );
    expect(await screen.findByRole("button", { name: "Try again" })).toBe(
      button
    );
    expect(button).toHaveFocus();
  });

  it("again without closing the details or taking the focus from them", async () => {
    await open();
    const before = screen.getByRole("alert");
    let fail: (cause: Error) => void = () => {};
    answer.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    const summary = screen.getByText("Technical details");
    await userEvent.click(summary);
    // user-event does not know that a summary takes the focus.
    act(() => summary.focus());
    expect(summary).toHaveFocus();
    expect(screen.getByText("The same cause")).toBeVisible();
    await act(async () => fail(new Error("The same cause")));

    await waitFor(() => expect(screen.getByRole("alert")).not.toBe(before));
    expect(screen.getByText("Technical details")).toHaveFocus();
    expect(screen.getByText("The same cause")).toBeVisible();
  });

  it("once when reads that nobody pressed for fail the same way", async () => {
    const { readByItself } = await open();
    const before = screen.getByRole("alert");

    await readByItself();
    await readByItself();

    expect(screen.getByRole("alert")).toBe(before);
  });

  it("no more after a press whose read has ended", async () => {
    const { readByItself } = await open();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
    await screen.findByRole("button", { name: "Try again" });
    const afterPress = screen.getByRole("alert");

    await readByItself();

    expect(screen.getByRole("alert")).toBe(afterPress);
  });
});
