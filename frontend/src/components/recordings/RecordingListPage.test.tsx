import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RecordingListPage } from "./RecordingListPage";

const { automation, deleteRecording, listRecordings } = vi.hoisted(() => ({
  automation: { projectId: "p" },
  deleteRecording: vi.fn(),
  listRecordings: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => automation,
}));
// The real button ignores simulated clicks.
vi.mock("@/components/ui/destructive-button", () => ({
  DestructiveButton: (props: Record<string, unknown>) => (
    <button type="button" aria-label="Delete" {...props} />
  ),
}));
vi.mock("@/services/service-factory", () => ({
  recordingService: { deleteRecording, listRecordings },
}));

describe("RecordingListPage", () => {
  beforeEach(() => {
    automation.projectId = "p";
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

  it("ignores a late answer for a project the user has left", async () => {
    const { rerender } = render(<RecordingListPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByText("Page 2 of 3");
    let answer: (list: unknown) => void = () => {};
    listRecordings.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    automation.projectId = "q";
    rerender(<RecordingListPage />);
    await waitFor(() =>
      expect(listRecordings).toHaveBeenLastCalledWith("q", undefined, 20, 20)
    );
    automation.projectId = "p";
    rerender(<RecordingListPage />);

    await act(async () => answer({ recordings: [], total: 5 }));

    screen.getByText("Page 2 of 3");
    expect(listRecordings).toHaveBeenLastCalledWith("p", undefined, 20, 20);
  });

  it("loads the list on screen again after a delete", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let finishDelete = () => {};
    deleteRecording.mockReturnValue(
      new Promise<void>((resolve) => {
        finishDelete = resolve;
      })
    );
    listRecordings.mockResolvedValue({
      recordings: [
        {
          id: "r",
          name: "Login",
          status: "completed",
          stats: {},
          tags: [],
          validation_errors: [],
          validation_warnings: [],
          created_at: "2026-01-01T00:00:00Z",
        },
      ],
      total: 1,
    });
    const { rerender } = render(<RecordingListPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    automation.projectId = "q";
    rerender(<RecordingListPage />);
    await waitFor(() => expect(listRecordings).toHaveBeenCalledTimes(2));

    await act(async () => finishDelete());

    expect(deleteRecording).toHaveBeenCalledWith("r");
    expect(listRecordings).toHaveBeenCalledTimes(3);
    expect(listRecordings).toHaveBeenLastCalledWith("q", undefined, 0, 20);
  });
});
