import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const create = vi.fn();
const source = vi.fn();
const read = vi.fn();
const save = vi.fn();
vi.mock("@/lib/api/operations/tenants", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api/operations/tenants")>(
    "@/lib/api/operations/tenants"
  )),
  createTenant: (...a: unknown[]) => create(...a),
  fetchPolicySource: () => source(),
}));
vi.mock("@/lib/api/newProjectPoliciesPreference", () => ({
  readNewProjectPolicies: () => read(),
  saveNewProjectPolicies: (...a: unknown[]) => save(...a),
}));
vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({ setActiveTenantId: vi.fn() }),
}));

import { CoordProjectCreateDialog } from "./CoordProjectCreateDialog";

const made = (mode: string) => ({
  tenant_id: "11111111-1111-1111-1111-111111111111",
  slug: "shop",
  display_name: "Shop",
  policies: { mode, copied: 18 },
});

beforeEach(() => {
  vi.clearAllMocks();
  source.mockResolvedValue({
    eligible: true,
    source_name: "Qontinui",
    policy_count: 18,
  });
  read.mockResolvedValue(null);
  save.mockResolvedValue(true);
  create.mockResolvedValue(made("current"));
});

async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByTestId("coord-project-create-name"), "Shop");
  await user.click(screen.getByTestId("coord-project-create-submit"));
  await screen.findByTestId("coord-project-create-success");
}

const open = () =>
  render(<CoordProjectCreateDialog open onOpenChange={() => undefined} />);
const theSwitch = () =>
  screen.findByTestId("coord-project-create-policies-switch");

describe("the policy choice of a new project", () => {
  it("is on by default and is sent", async () => {
    const user = userEvent.setup();
    open();
    expect((await theSwitch()).getAttribute("aria-checked")).toBe("true");
    expect(
      screen.queryByTestId("coord-project-create-policies-remember")
    ).toBeNull();
    await submit(user);
    expect(create).toHaveBeenCalledWith({
      display_name: "Shop",
      policies: "current",
    });
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByTestId("coord-project-create-notice")).toBeNull();
  });

  it("can be turned off for one project, without changing the default", async () => {
    const user = userEvent.setup();
    create.mockResolvedValue(made("published"));
    open();
    await user.click(await theSwitch());
    await submit(user);
    expect(create.mock.calls[0]?.[0].policies).toBe("published");
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByTestId("coord-project-create-notice")).toBeNull();
  });

  it("can be turned off for good", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await theSwitch());
    await user.click(
      screen.getByTestId("coord-project-create-policies-remember")
    );
    await submit(user);
    expect(save).toHaveBeenCalledWith("published");
  });

  it("starts off for someone who turned it off for good", async () => {
    read.mockResolvedValue("published");
    open();
    expect((await theSwitch()).getAttribute("aria-checked")).toBe("false");
  });

  it("stays off when the saved choice could not be read", async () => {
    read.mockResolvedValue("unread");
    open();
    expect((await theSwitch()).getAttribute("aria-checked")).toBe("false");
  });

  it("does not create a project before the choice is known", async () => {
    let answer: (v: unknown) => void = () => undefined;
    source.mockReturnValue(new Promise((r) => (answer = r)));
    const user = userEvent.setup();
    open();
    await user.type(screen.getByTestId("coord-project-create-name"), "Shop");
    const submitButton = screen.getByTestId("coord-project-create-submit");
    expect(submitButton.hasAttribute("disabled")).toBe(true);
    answer({ eligible: true, source_name: "Qontinui", policy_count: 18 });
    await theSwitch();
    await user.click(submitButton);
    await waitFor(() =>
      expect(create.mock.calls[0]?.[0].policies).toBe("current")
    );
  });

  it("says so when it could not be checked", async () => {
    source.mockResolvedValue(null);
    open();
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-project-create-policies-note").textContent
      ).toContain("could not be checked")
    );
  });

  it("offers nothing to anyone else, and sends nothing", async () => {
    source.mockResolvedValue({ eligible: false });
    const user = userEvent.setup();
    open();
    await waitFor(() => expect(source).toHaveBeenCalled());
    expect(screen.queryByTestId("coord-project-create-policies")).toBeNull();
    await submit(user);
    expect(create).toHaveBeenCalledWith({ display_name: "Shop" });
  });

  it("says so when coord did not copy, and when the default was not saved", async () => {
    read.mockResolvedValue("published");
    create.mockResolvedValue(made("published"));
    save.mockResolvedValue(false);
    const user = userEvent.setup();
    open();
    await user.click(await theSwitch());
    await user.click(
      screen.getByTestId("coord-project-create-policies-remember")
    );
    await submit(user);
    expect(
      screen
        .getAllByTestId("coord-project-create-notice")
        .map((n) => n.textContent)
        .join(" ")
    ).toMatch(/were not copied.*was not saved/);
  });
});
