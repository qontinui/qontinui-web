/** The picker lists the files of the project the editor has open. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  projectId: null as string | null,
  fetch: vi.fn(),
}));

vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: mocks.projectId }),
}));
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: mocks.fetch },
}));
vi.mock("../../TimingProperties", () => ({ TimingProperties: () => null }));
vi.mock("@/components/ui/code-editor", () => ({ default: () => null }));

import { CodeBlockActionProperties } from "./CodeBlockActionProperties";

// `parseInt` would turn this id into the number 3.
const PROJECT = "3f0c2f0e-6f0b-4a57-9a55-0d5d0f6f1c11";

type Props = Parameters<typeof CodeBlockActionProperties>[0];

function renderAction() {
  const props = {
    action: { id: "a", type: "CODE_BLOCK", config: { codeSource: "file" } },
    updateConfig: () => {},
  } as unknown as Props;
  render(<CodeBlockActionProperties {...props} />);
}

beforeEach(() => {
  mocks.fetch.mockReset();
  mocks.fetch.mockResolvedValue(
    new Response(JSON.stringify({ files: [] }), { status: 200 })
  );
});

describe("CodeBlockActionProperties", () => {
  it("asks for the open project's files by the project's id", async () => {
    mocks.projectId = PROJECT;
    renderAction();
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
    expect(mocks.fetch.mock.calls.map(([url]) => url)).toEqual([
      expect.stringMatching(new RegExp(`/api/v1/projects/${PROJECT}/files$`)),
    ]);
  });

  it("asks for nothing and says why when no project is open", () => {
    mocks.projectId = null;
    renderAction();
    fireEvent.click(screen.getByRole("button", { name: "Browse" }));
    expect(screen.getByText(/Open a project/)).toBeInTheDocument();
    expect(screen.queryByText(/Error loading files/)).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
