/**
 * /admin/coord/overlord/rules with text that is not saved: the page says where it
 * is, and asks before it is lost, whichever way you leave.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { MockInstance } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  address,
  button,
  edit,
  field,
  FOUR_ANSWERS,
  INTRODUCTION,
  linesUnder,
  maybe,
  noRuleFor,
  opened,
  part,
  pushed,
  row,
  serveActivity,
  setUp,
  setWidth,
  tearDown,
  TITLE,
  visit,
  write,
} from "./__fixtures__/rulesPage";
import { UnifiedSidebar } from "@/components/navigation/sidebar/UnifiedSidebar";
import {
  ONCE,
  PROOF,
  RESTART_LEFT,
  TAB_CLOSES,
  TWICE,
} from "../_rules/__fixtures__/documents";
import {
  arriveAt,
  asksBeforeYouLeave,
} from "../_shared/__fixtures__/navigation";
import { readAs, reader } from "../_shared/__fixtures__/reader";
import { coord } from "../_shared/__fixtures__/twoDocuments";
import OverlordRulesPage from "./page";

vi.mock("@/contexts/sidebar-context", () => ({
  useSidebar: () => ({
    preferredCollapsed: false,
    isCollapsed: false,
    setIsCollapsed: vi.fn(),
    layout: "desktop",
    drawerOpen: false,
    setDrawerOpen: vi.fn(),
    menuButtonRef: { current: null },
  }),
}));
vi.mock("@/contexts/product-mode-context", () => ({
  useProductMode: () => ({ mode: "ai", setMode: vi.fn() }),
}));
vi.mock("@/contexts/advanced-automation-context", () => ({
  useAdvancedAutomation: () => ({ showAdvancedAutomation: false }),
}));
vi.mock("@/contexts/active-runner-context", () => ({
  useActiveRunner: () => ({
    activeRunner: null,
    runners: [],
    pin: null,
    listState: "loaded",
    localityById: new Map(),
    resolution: { status: "unavailable" },
  }),
}));
vi.mock("@/lib/api/newProjectPoliciesPreference", () => ({
  readNewProjectPolicies: async () => null,
}));
vi.mock("@/components/navigation/sidebar/UserMenu", () => ({
  UserMenu: () => null,
}));
vi.mock("@/components/navigation/sidebar/_hooks/use-sidebar-projects", () => ({
  useSidebarProjects: () => ({ projectId: null, projects: [] }),
}));
vi.mock(
  "@/components/navigation/sidebar/_hooks/use-sidebar-organizations",
  () => ({
    useSidebarOrganizations: () => ({ switcherOrganizations: [] }),
  })
);

let confirm: MockInstance<typeof window.confirm>;

beforeEach(() => {
  setUp();
  confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
});
afterEach(() => {
  confirm.mockRestore();
  tearDown();
});

const ONCE_ID = ONCE.clause_id;
const PROOF_ID = PROOF.clause_id;
const TAB_ID = TAB_CLOSES.clause_id;
const TWICE_ID = TWICE.clause_id;
const question = (what: string) =>
  `What you wrote for ${what} is not saved yet. Leave the page and lose it?`;
const QUESTION = question("“It writes at most twice about the same thing”");

describe("the left menu", () => {
  const showMenu = () => render(<UnifiedSidebar />);

  it("asks before an entry leads away, and leaves the text when you stay", async () => {
    const user = await edit(TWICE_ID);
    showMenu();
    await write(user, "Then", "It stops.");
    await user.click(button("Work"));
    await user.click(button("Plans"));
    expect(confirm.mock.calls).toEqual([[QUESTION]]);
    expect(pushed).not.toHaveBeenCalled();
    expect(field("Then")).toHaveValue("It stops.");

    confirm.mockReturnValue(true);
    await user.click(button("Plans"));
    expect(pushed).toHaveBeenCalledWith("/admin/coord/plans");
  });

  it("asks before it chooses another project", async () => {
    const choose = vi.spyOn(reader.useOptionalTenant(), "setActiveTenantId");
    const user = await edit(TWICE_ID);
    showMenu();
    await write(user, "Then", "It stops.");
    await user.click(screen.getByRole("combobox", { name: "Active project" }));
    await user.click(
      await screen.findByRole("option", { name: "The project their-own" })
    );
    expect(confirm.mock.calls).toEqual([[QUESTION]]);
    expect(choose).not.toHaveBeenCalled();
    expect(field("Then")).toHaveValue("It stops.");
  });

  it("asks nothing when all is saved", async () => {
    const user = await edit(TWICE_ID);
    showMenu();
    await write(user, "Then", "It stops.");
    await user.click(part("save"));
    await waitFor(() => expect(maybe("form")).toBeNull());
    await user.click(button("Work"));
    await user.click(button("Plans"));
    expect(confirm).not.toHaveBeenCalled();
    expect(pushed).toHaveBeenCalledTimes(1);
  });
});

describe("another project", () => {
  it("never gets what you wrote for this one", async () => {
    arriveAt(`/admin/coord/overlord/rules?rule=${TWICE_ID}`);
    const { rerender } = render(<OverlordRulesPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId("overlord-rules-edit"));
    await write(user, "Then", "Only for the first project.");

    localStorage.setItem("qontinui.active_tenant_id", "another");
    readAs("admin");
    rerender(<OverlordRulesPage />);
    expect(await screen.findByTestId("overlord-rules-edit")).toBeVisible();
    expect(maybe("form")).toBeNull();
    expect(asksBeforeYouLeave()).toBe(false);
    await user.click(part("edit"));
    expect(field("Then")).toHaveValue(TWICE.action);
    expect(coord.rules.sent()).toEqual([]);
  });
});

describe("“Back” in the browser", () => {
  it("asks, and leaves you where you are when you stay", async () => {
    const user = await edit(TWICE_ID);
    await write(user, "Then", "It stops.");
    await user.click(part("heading-verdicts"));
    await user.click(row(PROOF_ID));
    const here = address();
    window.history.back();
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(address()).toBe(here));
    expect(opened(PROOF_ID)).toBeVisible();
  });
});

describe("a link away from the page", () => {
  it("names every rule whose text would be lost", async () => {
    const user = await edit(TWICE_ID);
    await write(user, "Then", "It stops.");
    await user.click(part("add"));
    await user.type(field(TITLE), "It asks first");
    await user.click(screen.getByRole("link", { name: "Training" }));
    expect(confirm.mock.calls).toEqual([
      [
        question(
          "“It writes at most twice about the same thing” and a new rule"
        ),
      ],
    ]);
  });
});

/** Everything in which you can write, and what it is beside a form. */
describe("what counts as written", () => {
  const typeInto = async (
    user: UserEvent,
    press: string,
    label: string
  ): Promise<void> => {
    await user.click(part(press));
    expect(asksBeforeYouLeave()).toBe(false);
    await user.type(field(label), "because");
  };

  it.each([
    [TWICE_ID, "edit", "Why do you change it? (optional)"],
    [TWICE_ID, "delete", "Why do you delete it? (optional)"],
    [ONCE_ID, "reject", "Why? (optional)"],
    [TAB_ID, "ask", "What should it do instead?"],
    [TAB_ID, "ask", "Why? (optional)"],
  ])("is what you typed for %s after “%s”: %s", async (id, press, label) => {
    const user = await visit(`?rule=${id}`);
    await typeInto(user, press, label);
    expect(asksBeforeYouLeave()).toBe(true);
    expect(row(id)).toHaveTextContent("not saved yet");
  });

  it("is not what the page filled in from your comment", async () => {
    await visit(`?add=${RESTART_LEFT.clause_id}`);
    await waitFor(() =>
      expect(field(TITLE)).toHaveValue("Only a restart was left")
    );
    expect(asksBeforeYouLeave()).toBe(false);
  });

  it("is not what the page filled in from a case, so the next one takes its place", async () => {
    serveActivity({
      no_rule: [
        noRuleFor("one", "Two sessions own one branch."),
        noRuleFor("two", "A session waits for nobody."),
      ],
    });
    const user = await visit("?heading=no-rule");
    await user.click(await screen.findByTestId("overlord-rules-write-one"));
    expect(asksBeforeYouLeave()).toBe(false);
    await user.click(part("write-two"));
    expect(field("When")).toHaveValue("A session waits for nobody.");
  });
});

describe("text out of sight", () => {
  it("is marked in its row, and one button leads back to it", async () => {
    const user = await edit(TWICE_ID);
    expect(maybe("go-on")).toBeNull();
    await write(user, "Then", "It stops.");
    expect(maybe("go-on")).toBeNull();
    await user.click(part("heading-verdicts"));
    await user.click(row(FOUR_ANSWERS.clause_id));
    expect(maybe("form")).toBeNull();

    await user.click(button("Go on with what you wrote"));
    expect(field("Then")).toHaveValue("It stops.");
    expect(linesUnder("Not sorted yet")).toEqual([
      "It writes at most twice about the same thing not saved yet",
    ]);
    await user.click(part("cancel"));
    expect(asksBeforeYouLeave()).toBe(false);
    expect(part("edit")).toBeVisible();
  });

  it("is led to one after the other when there is more than one", async () => {
    const user = await visit("?add=new");
    await user.type(field(TITLE), "It asks first");
    await user.click(row(PROOF_ID));
    await user.click(part("delete"));
    await user.type(
      field("Why do you delete it? (optional)"),
      "the runner does it"
    );
    await user.click(part("heading-suggested"));
    await user.click(row(ONCE.clause_id));
    await user.click(part("reject"));
    await user.type(field("Why? (optional)"), "too strict");

    await user.click(part("go-on"));
    expect(field(TITLE)).toHaveValue("It asks first");
    await user.click(part("go-on"));
    expect(field("Why do you delete it? (optional)")).toHaveValue(
      "the runner does it"
    );
    await user.click(part("go-on"));
    expect(field("Why? (optional)")).toHaveValue("too strict");
  });

  it("gives way to nothing else that you start with the same rule", async () => {
    const user = await visit(`?rule=${PROOF_ID}`);
    await user.click(part("delete"));
    await user.type(
      field("Why do you delete it? (optional)"),
      "no longer true"
    );
    // A suggestion for it, which allows more, would open a form of its own.
    coord.rules.serve(INTRODUCTION, [
      PROOF,
      { ...ONCE, links: [`replaces ${PROOF_ID}`, "question:finished"] },
    ]);
    await user.click(button("Read the rules again"));
    await user.click(
      await screen.findByTestId("overlord-rules-heading-suggested")
    );
    await user.click(row(ONCE_ID));
    await user.click(part("accept"));
    await user.click(part("looser"));
    expect(field("Why do you delete it? (optional)")).toHaveValue(
      "no longer true"
    );
    expect(opened(PROOF_ID)).toHaveTextContent(
      "This is what you began before. Save it or drop it first."
    );
  });

  it("stays with the rule on a large screen, where another one stands open by itself", async () => {
    setWidth(2560);
    const user = await visit("?heading=verdicts");
    await user.click(part("edit"));
    await write(user, "Then", "It answers in one word.");
    expect(address()).toBe(`?heading=verdicts&rule=${FOUR_ANSWERS.clause_id}`);
    await user.type(part("search"), "ten minutes");
    expect(field("Then")).toHaveValue("It answers in one word.");
  });
});
