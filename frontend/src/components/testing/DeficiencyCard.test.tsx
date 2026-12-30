/** One deficiency: opened, it says how to make the problem happen again. */

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, renderWithQueries, RUN_ID } from "@/test/executionApiFixture";

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { DeficiencyList } from "./DeficiencyList";

const ISSUE = `/api/v1/execution/issues/${RUN_ID}-issue`;

/** Records two deficiencies, and shows them. */
async function showCards(steps: string[] = ["Open the cart", "Press Pay"]) {
  api.record(
    {},
    [],
    [
      { title: "Cart is empty", reproduction_steps: steps },
      { title: "Pay is grey", reproduction_steps: ["Log out"] },
    ]
  );
  renderWithQueries(<DeficiencyList projectId="project-1" />);
  return {
    cart: await screen.findByRole("button", { name: "Cart is empty" }),
    pay: await screen.findByRole("button", { name: "Pay is grey" }),
  };
}

/** What an open card holds: the element its button controls. */
const opened = (button: HTMLElement) =>
  within(document.getElementById(button.getAttribute("aria-controls")!)!);

const stepsIn = async (button: HTMLElement) =>
  (await opened(button).findAllByRole("listitem")).map(
    (item) => item.textContent
  );

beforeEach(() => {
  api.reset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("a deficiency", () => {
  it("lists its steps to reproduce once it is open", async () => {
    const { cart } = await showCards();
    expect(api.requests.map(({ pathname }) => pathname)).not.toContain(
      `${ISSUE}-1`
    );

    await userEvent.click(cart);

    expect(await stepsIn(cart)).toEqual(["Open the cart", "Press Pay"]);
    expect(api.requests.at(-1)!.pathname).toBe(`${ISSUE}-1`);
    expect(document.body).not.toHaveTextContent(/Expected|Actual/);
  });

  it("says that no steps were recorded", async () => {
    const { cart } = await showCards([]);
    await userEvent.click(cart);

    expect(
      await screen.findByText("No steps to reproduce were recorded.")
    ).toBeInTheDocument();
  });

  it("says when they cannot be read, and reads them again", async () => {
    const { cart } = await showCards();
    api.failsWith = (path) => (path === `${ISSUE}-1` ? 500 : undefined);
    await userEvent.click(cart);

    expect(
      await screen.findByText("Couldn’t load the steps to reproduce.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/No steps/)).not.toBeInTheDocument();
    api.failsWith = () => undefined;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await stepsIn(cart)).toEqual(["Open the cart", "Press Pay"]);
  });

  it("shows its own steps when two are opened one after the other", async () => {
    const { cart, pay } = await showCards();
    let answerFirst = () => {};
    api.waitsFor = (path) =>
      path === `${ISSUE}-1`
        ? new Promise((resolve) => (answerFirst = resolve))
        : undefined;

    await userEvent.click(cart);
    await userEvent.click(pay);
    expect(await stepsIn(pay)).toEqual(["Log out"]);
    answerFirst();

    expect(await stepsIn(cart)).toEqual(["Open the cart", "Press Pay"]);
    expect(await stepsIn(pay)).toEqual(["Log out"]);
  });

  it.each(["{Enter}", " "])("opens and closes with the key %j", async (key) => {
    const { cart } = await showCards();
    for (let n = 0; n < 10 && document.activeElement !== cart; n++) {
      await userEvent.tab();
    }
    expect(cart).toHaveFocus();
    expect(cart).toHaveAttribute("aria-expanded", "false");

    await userEvent.keyboard(key);
    expect(cart).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard(key);
    expect(cart).toHaveAttribute("aria-expanded", "false");
  });

  it("opens by a click anywhere on its head", async () => {
    const { cart } = await showCards();

    await userEvent.click(screen.getAllByText(/^Created:/)[0]!);

    await waitFor(() => expect(cart).toHaveAttribute("aria-expanded", "true"));
  });
});
