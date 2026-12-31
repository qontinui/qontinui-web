import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RecordingListPage } from "./RecordingListPage";

const listRecordings = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: "p" }),
}));
vi.mock("@/services/service-factory", () => ({
  recordingService: { listRecordings },
}));

describe("RecordingListPage", () => {
  beforeEach(() => {
    listRecordings.mockReset();
    listRecordings.mockResolvedValue({ recordings: [], total: 45 });
  });

  it("starts at the newest recording and moves by whole pages", async () => {
    render(<RecordingListPage />);
    await waitFor(() =>
      expect(listRecordings).toHaveBeenLastCalledWith("p", undefined, 0, 20)
    );

    fireEvent.click(await screen.findByRole("button", { name: "Next" }));

    await waitFor(() =>
      expect(listRecordings).toHaveBeenLastCalledWith("p", undefined, 20, 20)
    );
  });

  it("goes back to the last page when the list gets shorter", async () => {
    render(<RecordingListPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(listRecordings).toHaveBeenLastCalledWith("p", undefined, 20, 20)
    );
    listRecordings.mockResolvedValue({ recordings: [], total: 5 });

    fireEvent.click(await screen.findByRole("button", { name: "Next" }));

    await waitFor(() =>
      expect(listRecordings).toHaveBeenLastCalledWith("p", undefined, 0, 20)
    );
  });
});
