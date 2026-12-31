/**
 * The list of deficiencies, from the API's answer to the screen: what the
 * search and the filters ask for, what the list does when a read fails, a page
 * is empty or another project is chosen, and its export.
 */

import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_CONNECTION_MESSAGE } from "@/services/http-client";
import {
  api,
  OTHER_RUN_ID,
  renderWithQueries,
  RUN_ID,
} from "@/test/executionApiFixture";

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("sonner", () => ({ toast }));

import { DeficiencyList } from "./DeficiencyList";

const ISSUES = "/api/v1/execution/issues";
const FAILED = "Couldn’t load the deficiencies.";
const NONE = /No deficiency has been reported for this project\./;

type RecordedIssues = NonNullable<Parameters<typeof api.record>[2]>;

/** `count` deficiencies, named "Fault 1", "Fault 2", … */
const faults = (count: number, fields: RecordedIssues[number] = {}) =>
  Array.from({ length: count }, (_, index) => ({
    title: `Fault ${index + 1}`,
    ...fields,
  }));

const showList = () =>
  renderWithQueries(<DeficiencyList projectId="project-1" />);

/** The requests for a page of the list, without the count of all. */
const asked = () =>
  api.requests
    .filter(({ pathname }) => pathname === ISSUES)
    .map(({ searchParams }) => Object.fromEntries(searchParams))
    .filter(({ limit }) => limit === "20");
const lastAsked = () => asked().at(-1);

async function choose(filter: string, option: string) {
  await userEvent.click(screen.getByRole("combobox", { name: filter }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
}

async function search(text: string) {
  await userEvent.type(await screen.findByRole("textbox"), text);
  await userEvent.click(screen.getByRole("button", { name: "Search" }));
}

const listFailsWith = (reason: number | string) => {
  api.failsWith = (path) => (path === ISSUES ? reason : undefined);
};

beforeEach(() => {
  api.reset();
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

describe("what is asked for", () => {
  it("starts with the open ones", async () => {
    api.record(
      {},
      [],
      [{ title: "Cart is empty" }, { title: "Old fault", status: "resolved" }]
    );
    showList();

    expect(await screen.findByText("Cart is empty")).toBeInTheDocument();
    expect(screen.queryByText("Old fault")).not.toBeInTheDocument();
    expect(asked()).toEqual([
      { project_id: "project-1", status: "open", limit: "20", offset: "0" },
    ]);
  });

  it("sends the search with the other filters, and returns to page 1", async () => {
    api.record(
      {},
      [],
      [
        ...faults(21, { severity: "critical" }),
        { title: "The login fails", severity: "critical" },
      ]
    );
    showList();
    await screen.findByText("Fault 1");
    await choose("Severity", "Critical");
    await userEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByText("Fault 21");

    await search("LOGIN");

    expect(await screen.findByText("The login fails")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByText("Fault 21")).not.toBeInTheDocument()
    );
    expect(lastAsked()).toEqual({
      project_id: "project-1",
      severity: "critical",
      status: "open",
      search: "LOGIN",
      limit: "20",
      offset: "0",
    });
  });

  it("searches with Enter, too", async () => {
    showList();
    await userEvent.type(await screen.findByRole("textbox"), "login{Enter}");

    await waitFor(() => expect(lastAsked()).toMatchObject({ search: "login" }));
  });

  it("never sends more than the API takes", async () => {
    showList();
    const box = await screen.findByRole("textbox");
    await userEvent.click(box);
    await userEvent.paste("x".repeat(201));
    await userEvent.keyboard("{Enter}");

    await waitFor(() =>
      expect(lastAsked()).toMatchObject({ search: "x".repeat(200) })
    );
  });

  it("can be the deficiencies of one run", async () => {
    api.record({}, [], [{ title: "Cart is empty" }]);
    api.record({ id: OTHER_RUN_ID }, [], [{ title: "Other fault" }]);
    renderWithQueries(
      <DeficiencyList projectId="project-1" testRunId={RUN_ID} />
    );

    expect(await screen.findByText("Cart is empty")).toBeInTheDocument();
    expect(screen.queryByText("Other fault")).not.toBeInTheDocument();
  });
});

describe("a page without a deficiency", () => {
  it("says that nothing matches the search, and clears it", async () => {
    api.record({}, [], [{ title: "Cart is empty" }]);
    showList();
    await screen.findByText("Cart is empty");
    await search("login");

    expect(
      await screen.findByText('No deficiency matches "login".')
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));

    expect(await screen.findByText("Cart is empty")).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(screen.getByRole("heading", { name: "Deficiencies" })).toHaveFocus();
  });

  it("says that no deficiency has been reported, and by whom none is", async () => {
    showList();

    const text = await screen.findByText(NONE);
    expect(text).toHaveTextContent(
      "No deficiency has been reported for this project. The Qontinui runner does not report any yet. Steps that failed are on the overview."
    );
    expect(
      screen.queryByRole("button", { name: /Clear/ })
    ).not.toBeInTheDocument();
  });

  it("does not say so when all of them are dealt with", async () => {
    api.record({}, [], [{ title: "Old fault", status: "resolved" }]);
    showList();

    await userEvent.click(
      await screen.findByRole("button", { name: "Clear the filters" })
    );

    expect(await screen.findByText("Old fault")).toBeInTheDocument();
    expect(screen.queryByText(NONE)).not.toBeInTheDocument();
  });

  it("gives way to the last page that has one", async () => {
    api.record({}, [], faults(21));
    showList();
    await userEvent.click(await screen.findByRole("button", { name: "Next" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Fault 21" })
    );

    await userEvent.click(
      await screen.findByRole("combobox", { name: "Status of Fault 21" })
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "Resolved" })
    );

    expect(await screen.findByText("Fault 1")).toBeInTheDocument();
    expect(lastAsked()).toMatchObject({ status: "open", offset: "0" });
    expect(screen.queryByText(/No deficiency/)).not.toBeInTheDocument();
  });
});

describe("a deficiency that a change of its status takes from the list", () => {
  async function resolve(title: string) {
    await userEvent.click(await screen.findByRole("button", { name: title }));
    await userEvent.click(
      await screen.findByRole("combobox", { name: `Status of ${title}` })
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "Resolved" })
    );
  }
  const said = (title: string) =>
    `“${title}” is now Resolved. The status filter leaves it out of this list.`;

  it("is said to have left, and the focus goes to the next one", async () => {
    api.record({}, [], faults(3));
    showList();
    // A region that is not hidden: a screen reader follows it from the start.
    const region = (await screen.findByRole("textbox"))
      .closest("[data-slot=card-header]")!
      .querySelector("[role=status]")!;
    expect(region).toBeEmptyDOMElement();
    expect(region).not.toHaveClass("empty:hidden");
    await resolve("Fault 2");

    expect(region).toContainElement(await screen.findByText(said("Fault 2")));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Fault 3" })).toHaveFocus()
    );

    // It is about this list only.
    await choose("Severity", "High");
    expect(screen.queryByText(said("Fault 2"))).not.toBeInTheDocument();
  });

  it("takes no focus that the reader has moved elsewhere", async () => {
    api.record({}, [], faults(3));
    showList();
    await screen.findByText("Fault 2");
    let answer = () => {};
    api.waitsFor = (path) =>
      path.endsWith("/issues")
        ? new Promise((resolve) => (answer = resolve))
        : undefined;
    await resolve("Fault 2");
    await userEvent.click(screen.getByRole("textbox"));

    answer();

    await screen.findByText(said("Fault 2"));
    await act(async () => {});
    expect(screen.getByRole("textbox")).toHaveFocus();
  });

  it("is not spoken of on another page", async () => {
    api.record({}, [], faults(22));
    showList();
    await resolve("Fault 3");
    await screen.findByText(said("Fault 3"));

    await userEvent.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() =>
      expect(screen.queryByText(said("Fault 3"))).not.toBeInTheDocument()
    );
  });

  it("leaves the focus on the heading when it was the last one", async () => {
    api.record({}, [], faults(2));
    showList();
    await resolve("Fault 2");

    expect(await screen.findByText(said("Fault 2"))).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Deficiencies" })
      ).toHaveFocus()
    );
  });

  it("is not said to have left while the list shows it", async () => {
    api.record({}, [], faults(1));
    showList();
    await screen.findByText("Fault 1");
    await choose("Status", "All statuses");
    await resolve("Fault 1");

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Fault 1" })).toBeInTheDocument();
    expect(screen.queryByText(/is now Resolved/)).not.toBeInTheDocument();
  });
});

describe("another project", () => {
  it("shows no row of the old one, and starts again", async () => {
    api.record({}, [], faults(21));
    const { rerender } = showList();
    await search("Fault");
    await userEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByText("Fault 21");
    api.waitsFor = () => new Promise(() => {});

    rerender(<DeficiencyList projectId="project-2" />);

    expect(screen.queryByText("Fault 21")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("");
    expect(lastAsked()).toEqual({
      project_id: "project-2",
      status: "open",
      limit: "20",
      offset: "0",
    });
  });
});

describe("a list that cannot be read", () => {
  it("says so without a connection, and reads itself when it is back", async () => {
    api.record({}, [], [{ title: "Cart is empty" }]);
    listFailsWith(NO_CONNECTION_MESSAGE);
    act(() => onlineManager.setOnline(false));
    showList();

    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    expect(screen.getByText(/no internet connection/)).toBeInTheDocument();
    expect(screen.queryByText(NONE)).not.toBeInTheDocument();

    api.failsWith = () => undefined;
    act(() => onlineManager.setOnline(true));

    expect(await screen.findByText("Cart is empty")).toBeInTheDocument();
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
  });

  it("keeps rows, filters and page buttons when a refresh fails", async () => {
    api.record({}, [], faults(21));
    const { client } = showList();
    await screen.findByText("Fault 1");
    listFailsWith(500);

    await act(() =>
      client.refetchQueries({ queryKey: ["testing", "deficiencies"] })
    );

    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    expect(screen.getByText("Fault 1")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Status" })).toBeVisible();
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
  });

  it("keeps the way back when the next page fails", async () => {
    api.record({}, [], faults(21));
    showList();
    await screen.findByText("Fault 1");
    listFailsWith(500);

    await userEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    expect(screen.queryByText("Fault 1")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Previous" }));

    expect(await screen.findByText("Fault 1")).toBeInTheDocument();
  });

  it("puts the focus on its heading after a try that worked", async () => {
    api.record({}, [], [{ title: "Cart is empty" }]);
    listFailsWith(500);
    showList();
    const again = await screen.findByRole("button", { name: "Try again" });
    api.failsWith = () => undefined;

    await userEvent.click(again);

    expect(await screen.findByText("Cart is empty")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Deficiencies" })
      ).toHaveFocus()
    );
  });
});

describe("exporting the deficiencies", () => {
  beforeEach(() => api.record({}, [], [{ title: "Cart is empty" }]));

  /** The Export button, once the list is there. */
  async function exportButton() {
    showList();
    await screen.findByText("Cart is empty");
    return screen.getByRole("button", { name: "Export" });
  }

  it("cannot be started twice", async () => {
    const button = await exportButton();
    api.requests = [];
    api.waitsFor = () => new Promise(() => {});

    await userEvent.click(button);

    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveFocus();
    expect(button).toHaveTextContent("Exporting…");
    await userEvent.click(button);
    expect(api.requests).toHaveLength(1);
  });

  it("takes the search and the filters along", async () => {
    const button = await exportButton();
    await search("cart");
    await waitFor(() => expect(lastAsked()).toMatchObject({ search: "cart" }));
    api.requests = [];

    await userEvent.click(button);

    expect(Object.fromEntries(api.requests[0]!.searchParams)).toMatchObject({
      project_id: "project-1",
      status: "open",
      search: "cart",
    });
  });

  it("says when it failed", async () => {
    const button = await exportButton();
    api.failsWith = () => 500;

    await userEvent.click(button);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Couldn't export the deficiencies.",
        expect.objectContaining({
          description: expect.stringContaining("isn't responding right now"),
        })
      )
    );
    expect(button).toHaveAttribute("aria-disabled", "false");
    expect(button).toHaveTextContent("Export");
  });
});
