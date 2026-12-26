/**
 * The way to the query catalogue (plan
 * `2026-12-24-digital-twin-presented-wording-and-catalogue-names` D5): the
 * link in the "All parts" dialog opens the Completeness tab and leaves the
 * focus on the catalogue's heading, from every tab and before the catalogue
 * has answered. Closing the dialog any other way still gives the focus back to
 * "All parts". The page, its dialogs and the catalogue are real.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderInPresentationMode } from "@/test/presentation";

const state = vi.hoisted(() => ({ catalog: {} as Record<string, unknown> }));

const idle = vi.hoisted(() => ({
  data: undefined,
  isLoading: false,
  isError: false,
  error: null,
  isFetching: false,
  dataUpdatedAt: 0,
  errorUpdatedAt: 0,
}));

vi.mock("./_hooks/useTwinCatalog", () => ({
  useTwinCatalog: () => state.catalog,
}));
vi.mock("./_hooks/useDigitalTwinSubspaces", () => ({
  useDigitalTwinSubspaces: () => idle,
}));
vi.mock("./_hooks/useSubspaceRaw", () => ({ useSubspaceRaw: () => idle }));
vi.mock("./_hooks/useTwinWorkUnits", () => ({ useTwinWorkUnits: () => idle }));
vi.mock("./_hooks/useDeliveryVerdict", () => ({
  useDeliveryVerdict: () => idle,
}));
vi.mock("./_hooks/useAppTwin", () => ({
  useAppTwin: () => ({ deviceId: null, online: true, apps: idle, graph: idle }),
}));
vi.mock("@qontinui/ui-bridge/react", () => ({
  useUIElement: () => ({ ref: () => {} }),
}));
// The runner-only panels, which no step here touches.
vi.mock("./_components/AskTheTwin", () => ({ AskTheTwin: () => null }));
vi.mock("./_components/UiBridgePanel", () => ({ UiBridgePanel: () => null }));

import { catalogDeclaring } from "./_lib/test-catalog";
import DigitalTwinPage from "./page";

const TABS = [
  "Twin map",
  "Completeness",
  "Lifecycle",
  "Delivery",
  "UI Bridge",
] as const;

const LINK = "digital-twin-index-open-catalogue";

const allParts = () => screen.getByTestId("digital-twin-open-index");
const heading = () =>
  screen.getByRole("heading", {
    level: 2,
    name: "Queryable surface (coord-served)",
  });

/** Past the timer in which a closed dialog hands its focus back. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

/** The elements scrolled into view, in order. */
let scrolledTo: Element[] = [];
const scrollIntoView = Element.prototype.scrollIntoView;

beforeEach(() => {
  state.catalog = { ...idle, data: catalogDeclaring(["schema", "deps"]) };
  scrolledTo = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledTo.push(this);
  };
});

afterEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
});

async function openFrom(tab: string) {
  const user = userEvent.setup();
  render(<DigitalTwinPage />);
  await user.click(screen.getByRole("tab", { name: tab }));
  await user.click(allParts());
  return user;
}

async function expectOnCatalogue() {
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await settled();
  expect(screen.getByRole("tab", { name: "Completeness" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  expect(heading()).toHaveFocus();
  expect(scrolledTo.at(-1)).toBe(heading());
}

describe("the link to the query catalogue", () => {
  it("is named in the dialog's header for the operator", async () => {
    await openFrom("Twin map");
    expect(
      within(screen.getByRole("dialog")).getByTestId(LINK)
    ).toHaveAccessibleName("Open the query catalogue");
  });

  for (const tab of TABS) {
    it(`opens Completeness from ${tab}, with the focus on the catalogue's heading`, async () => {
      const user = await openFrom(tab);
      await user.click(screen.getByTestId(LINK));
      await expectOnCatalogue();
    });
  }

  it("works by keyboard, and again from the tab it opened", async () => {
    const user = await openFrom("Twin map");
    screen.getByTestId(LINK).focus();
    await user.keyboard("{Enter}");
    await expectOnCatalogue();

    scrolledTo = [];
    await user.click(allParts());
    await user.click(screen.getByTestId(LINK));
    await expectOnCatalogue();
  });

  it("works while the catalogue is still loading", async () => {
    state.catalog = { ...idle, isLoading: true };
    const user = await openFrom("Delivery");
    await user.click(screen.getByTestId(LINK));
    await expectOnCatalogue();
    expect(screen.getByText("Loading catalog…")).toBeInTheDocument();
  });

  it("is spent once: coming back to Completeness by hand moves no focus there", async () => {
    const user = await openFrom("Twin map");
    await user.click(screen.getByTestId(LINK));
    await expectOnCatalogue();
    scrolledTo = [];
    await user.click(screen.getByRole("tab", { name: "Delivery" }));
    await user.click(screen.getByRole("tab", { name: "Completeness" }));
    expect(heading()).not.toHaveFocus();
    expect(scrolledTo).toEqual([]);
  });
});

describe('closing "All parts" without the link', () => {
  const CLOSINGS: readonly (readonly [
    string,
    (user: ReturnType<typeof userEvent.setup>) => Promise<void>,
  ])[] = [
    ["Escape", (user) => user.keyboard("{Escape}")],
    [
      "its Close button",
      (user) => user.click(screen.getByTestId("digital-twin-close-index")),
    ],
  ];

  for (const [how, close] of CLOSINGS) {
    it(`gives the focus back to the control after ${how}, also once the link was used`, async () => {
      const user = await openFrom("Twin map");
      await user.click(screen.getByTestId(LINK));
      await expectOnCatalogue();

      await user.click(allParts());
      await close(user);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled();
      expect(allParts()).toHaveFocus();
    });
  }
});

describe("the query catalogue while presenting", () => {
  it("has neither the link nor the table, and keeps its heading and sentence", async () => {
    const user = userEvent.setup();
    renderInPresentationMode(<DigitalTwinPage />, {
      uiBridge: {
        unobservable:
          "page.catalogue-link.test.tsx mocks @qontinui/ui-bridge/react",
      },
    });
    await user.click(allParts());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByTestId(LINK)).toBeNull();
    expect(document.body).not.toHaveTextContent("Open the query catalogue");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByRole("tab", { name: "Completeness" }));
    expect(screen.queryByRole("table")).toBeNull();
    expect(document.querySelector('[data-testid^="catalog-row-"]')).toBeNull();
    expect(
      screen.getByRole("heading", {
        level: 2,
        name: "What an agent can ask",
      })
    ).toBeInTheDocument();
  });
});
