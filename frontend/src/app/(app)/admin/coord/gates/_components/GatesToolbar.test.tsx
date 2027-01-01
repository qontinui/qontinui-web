/** The toolbar's own rules: what it shows, and what its two dialogs refresh. */
import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { NOW, RECONNECTING, answer } from "../__fixtures__/gates";
import { GatesToolbar } from "./GatesToolbar";

vi.mock("./RegisterDecisionGateDialog", () => ({
  RegisterDecisionGateDialog: (p: {
    open: boolean;
    onRegistered: () => void;
  }) => p.open && <button onClick={p.onRegistered}>registered</button>,
}));
vi.mock("./RunSweepDialog", () => ({
  RunSweepDialog: (p: { open: boolean; onCleared: () => void }) =>
    p.open && <button onClick={p.onCleared}>cleared</button>,
}));

const noop = () => {};
const onRefresh = vi.fn();
const toolbar = (overview = answer([])) => (
  <GatesToolbar
    overview={overview}
    updatedAt={NOW}
    decisionView={false}
    includeArchived={false}
    onToggleArchived={noop}
    autoRefresh
    onToggleAutoRefresh={noop}
    wouldReap={false}
    onToggleWouldReap={noop}
    refreshing={false}
    refreshDisabled={false}
    onRefresh={onRefresh}
  />
);

it("says 'updated' only for a fresh answer", () => {
  // Break: show the label while coord is reconnecting, beside the hint that
  // dates the kept copy.
  const { rerender } = render(toolbar());
  expect(screen.getByTestId("gates-updated-ago")).toBeInTheDocument();
  rerender(toolbar(answer([], {}, RECONNECTING)));
  expect(screen.queryByTestId("gates-updated-ago")).toBeNull();
});

it("re-reads the page after a registration and after a sweep", () => {
  // Break: drop `onRefresh` from either dialog.
  render(toolbar());
  fireEvent.click(screen.getByTestId("gates-register-decision"));
  fireEvent.click(screen.getByText("registered"));
  expect(onRefresh).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByTestId("gates-maintenance"));
  fireEvent.click(screen.getByTestId("gates-run-sweep"));
  fireEvent.click(screen.getByText("cleared"));
  expect(onRefresh).toHaveBeenCalledTimes(2);
});
