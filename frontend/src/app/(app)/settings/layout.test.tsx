import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/settings/account" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));

import SettingsLayout from "./layout";

afterEach(cleanup);

it("brings the open page's entry into view, and again when the page changes", () => {
  const scrolled: (string | null)[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.textContent);
  };
  const { rerender } = render(<SettingsLayout>page</SettingsLayout>);
  expect(screen.getByRole("button", { current: "page" })).toHaveTextContent(
    "Account"
  );
  expect(scrolled).toEqual(["Account"]);

  nav.pathname = "/settings/agents";
  rerender(<SettingsLayout>page two</SettingsLayout>);
  expect(scrolled).toEqual(["Account", "Agents"]);
});
