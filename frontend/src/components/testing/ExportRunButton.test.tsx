import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const service = vi.hoisted(() => ({ exportTestRun: vi.fn() }));
const toast = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/services/service-factory", () => ({ testingService: service }));
vi.mock("sonner", () => ({ toast }));

import { ExportRunButton } from "./ExportRunButton";

function renderPage(page: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
}

/** A file that is ready when the test says so. */
function fileLater() {
  let ready: (file: Blob) => void = () => {};
  service.exportTestRun.mockReturnValue(
    new Promise<Blob>((resolve) => (ready = resolve))
  );
  return { ready: () => act(async () => ready(new Blob(["{}"]))) };
}

/** The names of the files the browser was asked to save. */
let saved: string[];

beforeEach(() => {
  vi.resetAllMocks();
  saved = [];
  // jsdom has neither; both belong to the download, not to the button.
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: () => "blob:run",
      revokeObjectURL: () => {},
    })
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    saved.push(this.download);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("exporting a run", () => {
  it("saves the run as JSON, and cannot be pressed until it is there", async () => {
    const file = fileLater();
    renderPage(<ExportRunButton runId="run-1" />);

    await userEvent.click(screen.getByRole("button", { name: "Export" }));

    const busy = screen.getByRole("button", { name: "Exporting…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).toHaveFocus();
    await userEvent.click(busy);
    expect(service.exportTestRun).toHaveBeenCalledTimes(1);
    expect(service.exportTestRun).toHaveBeenCalledWith("run-1", "json");
    expect(saved).toEqual([]);

    await file.ready();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Export" })).toHaveAttribute(
        "aria-disabled",
        "false"
      )
    );
    expect(saved).toEqual(["test-run-run-1.json"]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says why it failed, and can be pressed again", async () => {
    service.exportTestRun.mockRejectedValue(
      new Error("GET /api/v1/execution/runs/run-1 failed: 403 - {}")
    );
    renderPage(<ExportRunButton runId="run-1" />);

    await userEvent.click(screen.getByRole("button", { name: "Export" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't export the run.", {
        description:
          "Your account doesn't have access to this project's information.",
      })
    );
    expect(screen.getByRole("button", { name: "Export" })).toHaveAttribute(
      "aria-disabled",
      "false"
    );
    expect(saved).toEqual([]);
  });
});

describe("in a list of runs", () => {
  it("is off only for the run whose file is made", async () => {
    const file = fileLater();
    renderPage(
      <>
        <ExportRunButton runId="run-1" runLabel="Order import, 28 Dec 22:10" />
        <ExportRunButton runId="run-2" runLabel="Invoices, 28 Dec 23:00" />
      </>
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Export Order import, 28 Dec 22:10" })
    );

    expect(
      screen.getByRole("button", {
        name: "Exporting… Order import, 28 Dec 22:10",
      })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("button", { name: "Export Invoices, 28 Dec 23:00" })
    ).toHaveAttribute("aria-disabled", "false");
    await file.ready();
  });

  it("does not open the run of its row, also not while it is off", async () => {
    const file = fileLater();
    const openRun = vi.fn();
    renderPage(
      <div onClick={openRun}>
        <ExportRunButton runId="run-1" runLabel="Order import, 28 Dec 22:10" />
      </div>
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Export Order import, 28 Dec 22:10" })
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: "Exporting… Order import, 28 Dec 22:10",
      })
    );

    expect(openRun).not.toHaveBeenCalled();
    await file.ready();
  });
});
