import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ScreenshotThumbnailStrip } from "./ScreenshotThumbnailStrip";

describe("ScreenshotThumbnailStrip", () => {
  it("scrolls the pane with its arrows", () => {
    const { container } = render(
      <ScreenshotThumbnailStrip
        screenshots={["a", "b", "c", "d"].map((id) => ({ id }))}
        currentIndex={0}
        onScreenshotSelect={() => {}}
        onScreenshotRemove={() => {}}
        onAddScreenshot={() => {}}
      />
    );
    const viewport = container.querySelector(
      '[data-slot="scroll-area-viewport"]'
    )!;
    // jsdom has no scrollBy. Only the pane gets one, because only it scrolls.
    const scrollBy = vi.fn();
    viewport.scrollBy = scrollBy;
    const arrow = (side: string) =>
      container.querySelector(`.lucide-chevron-${side}`)!.closest("button")!;

    fireEvent.click(arrow("right"));
    expect(scrollBy).toHaveBeenLastCalledWith(
      expect.objectContaining({ left: 150 })
    );
    fireEvent.click(arrow("left"));
    expect(scrollBy).toHaveBeenLastCalledWith(
      expect.objectContaining({ left: -150 })
    );
  });
});
