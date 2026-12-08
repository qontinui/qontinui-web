import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: state.replace }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: state.user, loading: false }),
}));

import { SIGNED_IN_HOME, SignedInRedirect } from "./signed-in-redirect";

beforeEach(() => {
  state.user = null;
  state.replace.mockClear();
});

// AC-2 of plan 2026-12-08-qontinui-io-landing-page-shows-the-factorys-built-products: `/` stays the
// public landing for anonymous visitors and forwards a signed-in user to the authenticated home.
describe("SignedInRedirect on /", () => {
  it("forwards a signed-in visitor to the Coord Console", () => {
    state.user = { id: "u" };
    render(<SignedInRedirect />);
    expect(SIGNED_IN_HOME).toBe("/admin/coord");
    expect(state.replace).toHaveBeenCalledWith("/admin/coord");
  });

  it("leaves an anonymous visitor on the landing page", () => {
    render(<SignedInRedirect />);
    expect(state.replace).not.toHaveBeenCalled();
  });
});
