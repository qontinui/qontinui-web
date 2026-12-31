import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const status = vi.fn();
const copy = vi.fn();
vi.mock("@/lib/api/operations/coordPromptDocuments", () => ({
  fetchOwnerCopyStatus: (...a: unknown[]) => status(...a),
  copyPoliciesFromOwner: (...a: unknown[]) => copy(...a),
}));

import { PINNED_PAGE, sectionRenderer } from "../__fixtures__/pageWriteGuard";
import {
  ownerCopySummary,
  type OwnerCopyDocument,
  type OwnerCopyState,
  type OwnerCopyStatus,
} from "../_lib/ownerCopy";
import { OwnerPoliciesSection } from "./OwnerPoliciesSection";

const doc = (
  name: string,
  state: OwnerCopyState,
  same_text = false
): OwnerCopyDocument => ({
  name,
  state,
  same_text,
  version: 1,
  source_version: 2,
  copied_version: 1,
});

const served = (over: Partial<OwnerCopyStatus>): OwnerCopyStatus => ({
  follows: false,
  can_copy: true,
  outside_reader_count: 0,
  documents: [
    doc("git-operations", "not_following"),
    doc("testing", "current"),
  ],
  preview_token: "t1",
  ...over,
});

const renderSection = sectionRenderer(PINNED_PAGE);

const mount = (onCopied = vi.fn()) => {
  renderSection(<OwnerPoliciesSection onCopied={onCopied} />);
  return onCopied;
};

beforeEach(() => vi.clearAllMocks());

describe("OwnerPoliciesSection", () => {
  it("copies exactly the list the operator confirmed", async () => {
    status
      .mockResolvedValueOnce(served({}))
      .mockResolvedValue(served({ preview_token: "t2" }));
    copy.mockResolvedValue({ written: 1 });
    const user = userEvent.setup();
    const onCopied = mount();
    await user.click(await screen.findByTestId("owner-policies-copy"));
    const list = await screen.findByTestId("owner-policies-list");
    expect(list.textContent).toContain("git-operations");
    expect(list.textContent).not.toContain("testing");
    await user.click(screen.getByTestId("owner-policies-confirm"));
    // The token of the read the dialog shows, not of the page load.
    await waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
    expect(copy.mock.calls[0]?.[0]).toBe("t2");
    await waitFor(() => expect(onCopied).toHaveBeenCalledTimes(1));
  });

  it("keeps the dialog open and says why when coord refuses", async () => {
    status.mockResolvedValue(served({}));
    copy.mockRejectedValue(
      new Error('POST /x failed: 409 - {"error":"preview_moved"}')
    );
    const user = userEvent.setup();
    const onCopied = mount();
    await user.click(await screen.findByTestId("owner-policies-copy"));
    await user.click(await screen.findByTestId("owner-policies-confirm"));
    expect(
      (await screen.findByTestId("owner-policies-refusal")).textContent
    ).toContain("changed since you opened");
    expect(onCopied).not.toHaveBeenCalled();
  });

  it.each([
    [
      "an unrelated project",
      () => Promise.resolve({ follows: false, can_copy: false }),
    ],
    [
      "a coord without the door",
      () => Promise.reject(new Error("GET /x failed: 404 - ")),
    ],
  ])("shows nothing for %s", async (_what, answer) => {
    status.mockImplementationOnce(answer);
    mount();
    await waitFor(() => expect(status).toHaveBeenCalled());
    // The answer, and the render after it.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByTestId("owner-policies")).toBeNull();
  });

  it("does not claim that nothing was copied when no answer came", async () => {
    status.mockResolvedValueOnce(served({})).mockResolvedValueOnce(served({}));
    copy.mockRejectedValue(new Error("POST /x failed: 504 - timeout"));
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId("owner-policies-copy"));
    // The read after the attempt fails too; the dialog and its text stay.
    status.mockRejectedValue(new Error("GET /x failed: 504 - "));
    await user.click(await screen.findByTestId("owner-policies-confirm"));
    expect(
      (await screen.findByTestId("owner-policies-refusal")).textContent
    ).toContain("may or may not");
    expect(screen.getByTestId("owner-policies-dialog")).toBeTruthy();
  });

  it("finds out that a copy without an answer landed", async () => {
    status
      .mockResolvedValueOnce(served({}))
      .mockResolvedValueOnce(served({}))
      .mockResolvedValue(
        served({ follows: true, documents: [doc("testing", "current")] })
      );
    copy.mockRejectedValue(new Error("POST /x failed: 504 - timeout"));
    const user = userEvent.setup();
    const onCopied = mount();
    await user.click(await screen.findByTestId("owner-policies-copy"));
    await user.click(await screen.findByTestId("owner-policies-confirm"));
    await waitFor(() =>
      expect(screen.queryByTestId("owner-policies-dialog")).toBeNull()
    );
    expect(onCopied).toHaveBeenCalledTimes(1);
  });

  it("offers no button to someone who may not copy", async () => {
    status.mockResolvedValue(served({ follows: true, can_copy: false }));
    mount();
    await screen.findByTestId("owner-policies-summary");
    expect(screen.queryByTestId("owner-policies-copy")).toBeNull();
  });
});

describe("ownerCopySummary", () => {
  const say = (over: Partial<OwnerCopyStatus>) =>
    ownerCopySummary(served({ follows: true, ...over }));

  it("names what waits, and why", () => {
    expect(
      say({ documents: [doc("a", "awaiting_approval"), doc("b", "edited")] })
    ).toBe(
      "1 of 2 policies here follow the owner's current ones. 1 policy waits for an administrator's approval, because an agent made the change. 1 policy was edited here and stays as edited."
    );
  });

  it("does not count policies that are not followed as followed", () => {
    expect(
      say({ documents: [doc("a", "current"), doc("b", "missing")] })
    ).toContain("1 of 2 policies here follow");
  });

  it("says that updates stopped rather than that they arrive", () => {
    const text = say({
      outside_reader_count: 1,
      documents: [doc("a", "behind")],
    });
    expect(text).toContain("no longer updated");
    expect(text).not.toContain("ten minutes");
  });
});
