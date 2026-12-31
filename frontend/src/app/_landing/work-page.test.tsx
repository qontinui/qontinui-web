import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: null, loading: false }),
}));

import { WorkPage } from "./work-page";

beforeEach(() => {
  render(<WorkPage />);
});

// Acceptance criteria of plan 2026-12-08-qontinui-io-landing-page-shows-the-factorys-built-products,
// which moved here from `/` with the page's content. Links and withheld names: `public-pages.test.tsx`.
describe("the work page at /work", () => {
  it("AC-1: carries every section", () => {
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Two products the factory built.",
      })
    ).toBeInTheDocument();
    for (const id of ["portofino", "b2b", "method", "contact"]) {
      expect(document.getElementById(id)).not.toBeNull();
    }
    expect(
      screen.getByRole("heading", { level: 2, name: "Portofino Pizzeria" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "B2B trade portal" })
    ).toBeInTheDocument();
  });

  it("AC-6: shows no cost figure, no hours-saved claim and no demo-login promise", () => {
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/hours saved|\$\s?\d|€\s?\d|\d\s?€/i);
    expect(text).not.toMatch(/demo login|send (you )?a login|log-?in details/i);
    expect(text).toMatch(/Ask us for a walkthrough/);
  });

  it("states the source and as-of date of its numbers", () => {
    expect(document.body.textContent).toMatch(/Sources, as of 8 Dec 2026/);
  });
});
