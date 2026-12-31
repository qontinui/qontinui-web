import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./error-boundary";

function Throws(): never {
  throw new Error("this part failed");
}

describe("ErrorBoundary, when its child throws", () => {
  beforeEach(() => {
    // React logs caught render errors; keep the test output readable.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows nothing with fallback={null}", () => {
    const { container } = render(
      <ErrorBoundary fallback={null}>
        <Throws />
      </ErrorBoundary>
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows its error card without a fallback", () => {
    render(
      <ErrorBoundary>
        <Throws />
      </ErrorBoundary>
    );
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
  });
});
