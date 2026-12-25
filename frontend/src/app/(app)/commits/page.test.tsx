/**
 * /commits lays its content out at the pane's own width. Without that, one
 * long session name made the whole page 2,345 px wide, and the Refresh button
 * and half the tables' columns lay out of sight.
 */

import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { id: "u" }, isLoading: false, loading: false }),
}));
vi.mock("@/components/commits/CommitLineage", () => ({
  CommitLineage: () => <div data-testid="lineage" />,
}));

import CommitsPage from "./page";

it("lays the page's content out at the scrolling pane's width", () => {
  const { getByTestId } = render(<CommitsPage />);
  const pane = getByTestId("lineage").closest(
    '[data-slot="scroll-area-viewport"]'
  );
  expect(pane).toHaveClass("[&>div]:!block");
});
