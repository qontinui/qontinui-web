import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MonitorDisplay, MonitorSelector } from "./monitor-selector";

vi.mock("@/hooks/useRunnerMonitors", () => ({
  useRunnerMonitors: () => ({ monitors: [], isRunnerConnected: false }),
}));

describe("an element on all monitors", () => {
  it("is shown as such and can be put on one display", () => {
    const onChange = vi.fn();
    render(<MonitorSelector monitors={[-1]} onChange={onChange} />);
    expect(screen.getByText(/Uses all displays/)).toBeInTheDocument();

    fireEvent.click(screen.getByText("Display 0"));

    expect(onChange).toHaveBeenCalledWith([0]);
  });

  it("has a label", () => {
    render(<MonitorDisplay monitors={[-1]} />);
    expect(screen.getByText("All displays")).toBeInTheDocument();
  });
});
