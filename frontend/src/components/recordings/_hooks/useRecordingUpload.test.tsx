import { act, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const fx = vi.hoisted(() => ({ upload: vi.fn(), error: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { error: fx.error, success: vi.fn() } }));
vi.mock("@/services/service-factory", () => ({
  recordingService: { uploadRecording: fx.upload },
}));

import { FileDropZone } from "../_components/FileDropZone";
import { useRecordingUpload } from "./useRecordingUpload";

function zip(size: number): File {
  const file = new File(["x"], "run.zip");
  Object.defineProperty(file, "size", { value: size });
  return file;
}

function choose(file: File) {
  const hook = renderHook(() => useRecordingUpload());
  act(() =>
    hook.result.current.handleFileInputChange({
      target: { files: [file] },
    } as unknown as React.ChangeEvent<HTMLInputElement>)
  );
  return hook;
}

beforeEach(() => vi.clearAllMocks());

it("refuses a recording over 100 MB before any upload starts", async () => {
  const { result } = choose(zip(100_000_001));
  expect(result.current.state.file).toBeNull();
  expect(fx.error).toHaveBeenCalledWith("File size must be at most 100 MB");
  await act(() => result.current.handleUpload());
  expect(fx.upload).not.toHaveBeenCalled();
});

it("takes a recording of exactly 100 MB", () => {
  const { result } = choose(zip(100_000_000));
  expect(result.current.state.file).not.toBeNull();
  expect(fx.error).not.toHaveBeenCalled();
});

it("the page says 100 MB", () => {
  render(
    <FileDropZone
      file={null}
      dragActive={false}
      disabled={false}
      fileInputRef={{ current: null }}
      onDrag={vi.fn()}
      onDrop={vi.fn()}
      onFileInputChange={vi.fn()}
      onClearFile={vi.fn()}
    />
  );
  expect(screen.getByText(/max 100 MB/)).toBeInTheDocument();
});
