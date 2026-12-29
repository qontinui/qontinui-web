import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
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

  it("shows nothing for an unrelated project and for a coord without it", async () => {
    status.mockResolvedValueOnce({ follows: false, can_copy: false });
    mount();
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect(screen.queryByTestId("owner-policies")).toBeNull();
    status.mockRejectedValueOnce(new Error("GET /x failed: 404 - "));
    mount();
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("owner-policies")).toBeNull();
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
      "The policies here follow the owner's current ones. 1 change waits for your approval, because an agent made it. 1 policy was edited here and stays as edited."
    );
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
