/**
 * The members page must not say "Invitation sent" when no email was sent.
 *
 * The page lives in qontinui-cloud-control, whose own test files no runner
 * collects, so its behaviour is asserted here, through the `@cloud` specifier
 * the `/organizations/[id]/members` shim uses. Skipped without the overlay,
 * where that specifier is the `cloud-absent/` stub.
 */
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const user = { id: "user-1" };
  return {
    auth: { user, loading: false },
    inviteMember: vi.fn(),
    toast: {
      success: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
    // Stable references: the page reloads when any of these changes.
    organization: {
      members: [],
      switchOrg: vi.fn(async () => {}),
      getMembers: vi.fn(async () => {}),
      updateMemberRole: vi.fn(),
      removeMember: vi.fn(),
    },
    getOrganization: vi.fn(async () => ({
      id: "org-1",
      name: "Analytical Engines",
      owner_id: user.id,
    })),
  };
});

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useParams: () => ({ id: "org-1" }),
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/contexts/auth-context", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/hooks/useOrganization", () => ({
  useOrganization: () => ({
    ...mocks.organization,
    inviteMember: mocks.inviteMember,
  }),
}));
vi.mock("@/services/service-factory", () => ({
  organizationService: { getOrganization: mocks.getOrganization },
}));

const composed = fs.existsSync(
  path.resolve(
    process.cwd(),
    "node_modules/@qontinui/cloud-control/package.json"
  )
);

/** Invite someone the way the organisation's owner does. */
async function inviteFromThePage(): Promise<void> {
  const { default: MembersPage } =
    await import("@cloud/routes/organizations/[id]/members/page");
  render(<MembersPage />);
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Invite Member" })
  );
  await user.type(screen.getByLabelText("Email Address"), "ada@example.com");
  await user.click(screen.getByRole("button", { name: "Send Invitation" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  );
}

describe.skipIf(!composed)("inviting a member", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("says the invitation was sent when its email was sent", async () => {
    mocks.inviteMember.mockResolvedValue({ email_sent: true });
    await inviteFromThePage();
    expect(mocks.toast.success).toHaveBeenCalledWith(
      "Invitation sent to ada@example.com"
    );
    expect(mocks.toast.warning).not.toHaveBeenCalled();
  });

  it("warns when the email was not sent, and sends it again on request", async () => {
    mocks.inviteMember.mockResolvedValueOnce({ email_sent: false });
    await inviteFromThePage();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    expect(mocks.toast.warning).toHaveBeenCalledTimes(1);
    const [message, options] = mocks.toast.warning.mock.calls[0]!;
    expect(message).toBe("Invitation saved, but the email was not sent");
    expect(options.action.label).toBe("Send again");

    mocks.inviteMember.mockResolvedValueOnce({ email_sent: true });
    await act(async () => options.action.onClick(new MouseEvent("click")));
    expect(mocks.inviteMember).toHaveBeenCalledTimes(2);
    expect(mocks.inviteMember).toHaveBeenLastCalledWith(
      "org-1",
      "ada@example.com",
      "member"
    );
    expect(mocks.toast.loading.mock.calls[0]![1].id).toBe(options.id);
    expect(mocks.toast.dismiss).toHaveBeenCalledExactlyOnceWith(options.id);
    expect(mocks.toast.success).toHaveBeenCalledTimes(1);
  });

  it("says why a repeat failed and offers it once more", async () => {
    mocks.inviteMember.mockResolvedValueOnce({ email_sent: false });
    await inviteFromThePage();
    const [, options] = mocks.toast.warning.mock.calls[0]!;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.inviteMember.mockRejectedValueOnce(
      new Error("User is already a member")
    );
    await act(async () => options.action.onClick(new MouseEvent("click")));
    logged.mockRestore();
    expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith(
      "Failed to send the invitation to ada@example.com",
      { ...options, description: "User is already a member" }
    );
    expect(options.duration).toBe(Infinity);
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it("replaces the warning when a later invite is sent", async () => {
    mocks.inviteMember.mockResolvedValueOnce({ email_sent: false });
    await inviteFromThePage();
    const [, options] = mocks.toast.warning.mock.calls[0]!;
    cleanup();
    // The page may have closed a notice that an earlier test left open.
    mocks.toast.dismiss.mockClear();
    mocks.inviteMember.mockResolvedValueOnce({ email_sent: true });
    await inviteFromThePage();
    expect(mocks.toast.dismiss).toHaveBeenCalledExactlyOnceWith(options.id);
  });
});
