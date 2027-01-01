/**
 * The CODE_BLOCK file picker reads `GET /api/v1/projects/{id}/files`, the
 * listing that checks the caller's access to the project.
 */

import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("@/services/service-factory", () => ({ httpClient: http }));

import { PythonFileBrowser } from "@/components/code-execution/PythonFileBrowser";
import { useCodeExecutionFiles } from "./useCodeExecutionFiles";

const PROJECT = "3f0c2f0e-6f0b-4a57-9a55-0d5d0f6f1c11";

function file(path: string, modified_at: string | null = null) {
  const name = path.split("/").pop() ?? path;
  return {
    path,
    name,
    size_bytes: 2048,
    extension: name.slice(name.lastIndexOf(".")),
    is_directory: false,
    created_at: null,
    modified_at,
  };
}

function answer(body: unknown, status = 200) {
  http.fetch.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })
  );
}

beforeEach(() => {
  http.fetch.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("useCodeExecutionFiles", () => {
  it("lists the project's Python files, sorted by path", async () => {
    answer({
      files: [
        file("scripts/b.py", "2027-01-01T10:00:00Z"),
        file("README.md"),
        file("lib/a.py"),
      ],
      total_count: 3,
      total_size_bytes: 6144,
    });
    const { result } = renderHook(() =>
      useCodeExecutionFiles({ projectId: PROJECT })
    );

    await waitFor(() => expect(result.current.files).toHaveLength(2));
    expect(http.fetch.mock.calls.map(([url]) => url)).toEqual([
      expect.stringMatching(new RegExp(`/api/v1/projects/${PROJECT}/files$`)),
    ]);
    expect(result.current.files).toEqual([
      {
        path: "lib/a.py",
        name: "a.py",
        size: 2048,
        lastModified: null,
        isValid: true,
      },
      {
        path: "scripts/b.py",
        name: "b.py",
        size: 2048,
        lastModified: "2027-01-01T10:00:00Z",
        isValid: true,
      },
    ]);
    expect(result.current.error).toBeNull();
  });

  it("shows the server's reason when the project is refused", async () => {
    answer(
      {
        error: "project_not_found",
        message: "Project not found",
        timestamp: "2027-01-01T10:00:00Z",
        path: `/api/v1/projects/${PROJECT}/files`,
      },
      404
    );
    const { result } = renderHook(() =>
      useCodeExecutionFiles({ projectId: PROJECT })
    );

    await waitFor(() =>
      expect(result.current.error).toContain("Project not found")
    );
    expect(result.current.files).toEqual([]);
    expect(result.current.isLoading).toBe(false);
  });

  it.each([
    ["old", "new"],
    ["new", "old"],
  ])(
    "ignores the earlier project's answer (%s first)",
    async (first, second) => {
      const answers = new Map<string, (path: string) => void>();
      http.fetch.mockImplementation(
        (url: string) =>
          new Promise((resolve) => {
            answers.set(url.split("/").at(-2) ?? "", (path) =>
              resolve(new Response(JSON.stringify({ files: [file(path)] })))
            );
          })
      );
      const { result, rerender } = renderHook(
        ({ projectId }) => useCodeExecutionFiles({ projectId }),
        { initialProps: { projectId: "old" } }
      );
      rerender({ projectId: "new" });
      await act(async () => answers.get(first)?.(`${first}.py`));
      expect(result.current.isLoading).toBe(first === "old");
      await act(async () => answers.get(second)?.(`${second}.py`));

      expect(result.current.files.map((f) => f.path)).toEqual(["new.py"]);
      expect(result.current.isLoading).toBe(false);
    }
  );

  it("drops the list as soon as another project is open", async () => {
    answer({ files: [file("old.py")] });
    const { result, rerender } = renderHook(
      ({ projectId }) => useCodeExecutionFiles({ projectId }),
      { initialProps: { projectId: "old" } }
    );
    await waitFor(() => expect(result.current.files).toHaveLength(1));
    http.fetch.mockReturnValue(new Promise(() => {}));
    rerender({ projectId: "new" });
    expect(result.current.files).toEqual([]);
  });

  it("asks for nothing without a project", () => {
    renderHook(() => useCodeExecutionFiles({}));
    expect(http.fetch).not.toHaveBeenCalled();
  });
});

describe("PythonFileBrowser", () => {
  it("shows no date for a file that has none", () => {
    render(
      <PythonFileBrowser
        onSelectFile={() => {}}
        files={[
          {
            path: "a.py",
            name: "a.py",
            size: 2048,
            lastModified: null,
            isValid: true,
          },
        ]}
      />
    );
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();
    expect(screen.queryByText(/1970|Invalid Date/)).toBeNull();
    expect(screen.queryByText(/^[A-Z][a-z]{2} \d/)).toBeNull();
  });
});
