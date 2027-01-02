/**
 * The whole Training page over two made-up documents. For tests only. It also
 * stands in for the server's routes, so a test imports it before everything else
 * of these pages.
 */

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect, vi } from "vitest";
import {
  fetchOverlordActivity,
  type OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import { listOverlordInterventions } from "@/lib/api/operations/overlordInterventions";
import { installMatchMedia, type MatchMediaStub } from "@/test/match-media";
import { activityOf, minutesAgo, NOW } from "../../__fixtures__/activity";
import { wirePage } from "../../__fixtures__/record";
import { COMMENTS } from "../../_rules/__fixtures__/comments";
import { PREAMBLE, RULES } from "../../_rules/__fixtures__/documents";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { arriveAt } from "../../_shared/__fixtures__/navigation";
import { readAs } from "../../_shared/__fixtures__/reader";
import { coord } from "../../_shared/__fixtures__/twoDocuments";
import OverlordTrainingPage from "../page";

vi.mock("next/navigation", async () => {
  const { navigation } = await import("../../_shared/__fixtures__/navigation");
  return navigation;
});
vi.mock("@/contexts/auth-context", async () => {
  const { reader } = await import("../../_shared/__fixtures__/reader");
  return { useAuth: reader.useAuth };
});
vi.mock("@/contexts/tenant-context", async () => {
  const { reader } = await import("../../_shared/__fixtures__/reader");
  return { useOptionalTenant: reader.useOptionalTenant };
});
vi.mock("@/lib/api/operations/overlordActivity", async (original) => ({
  ...(await original<object>()),
  fetchOverlordActivity: vi.fn(),
}));
vi.mock("@/lib/api/operations/overlordInterventions", () => ({
  listOverlordInterventions: vi.fn(),
}));
vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../../_shared/__fixtures__/twoDocuments");
  return routes;
});

/** What coord answers when the page asks for the decisions on one session. */
export const records = vi.mocked(listOverlordInterventions);
/** The ids of the elements that the page scrolled to. */
export const scrolledTo = vi.fn();

/** Coord holds these comments, in the first version of the document. */
export function serveComments(comments: readonly Entry[]): void {
  coord.comments.serve(
    "The comments.",
    comments.map(({ clause }) => clause)
  );
}

/** What the runs of the last 30 days did; the last one read the first version. */
export function serveActivity(over: Partial<OverlordActivity> = {}): void {
  vi.mocked(fetchOverlordActivity).mockResolvedValue(
    activityOf([], {
      hours: 720,
      runs: [{ at: minutesAgo(5), rules: 1, comments: 1 }],
      ...over,
    })
  );
}

let project = 0;
let screenOf: MatchMediaStub;

/** Every test has a project of its own: what an earlier version read is kept. */
export function setUp(): void {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  screenOf = installMatchMedia(1280);
  Element.prototype.scrollIntoView = function () {
    if (this.id) scrolledTo(this.id);
  };
  scrolledTo.mockReset();
  localStorage.clear();
  project += 1;
  localStorage.setItem("qontinui.active_tenant_id", `training-${project}`);
  readAs("admin");
  coord.rules.serve(PREAMBLE, RULES);
  serveComments(COMMENTS);
  serveActivity();
  records.mockReset().mockResolvedValue(wirePage([]));
}

export function tearDown(): void {
  screenOf.restore();
  vi.useRealTimers();
}

export function setWidth(width: number): void {
  act(() => screenOf.setWidth(width));
}

export const part = (id: string) =>
  screen.getByTestId(`overlord-training-${id}`);
export const maybe = (id: string) =>
  screen.queryByTestId(`overlord-training-${id}`);
export const field = (label: string) => screen.getByLabelText(label);

/** What the page shows of an opened comment. */
export const opened = (comment: Pick<Entry, "id">) =>
  part(`opened-${comment.id}`);
export const row = (comment: Pick<Entry, "id">) => part(`row-${comment.id}`);
/** The ids of the comments in the list, from top to bottom. */
export const listed = () =>
  screen
    .queryAllByTestId(/^overlord-training-row-/)
    .map((line) => line.dataset.testid?.replace("overlord-training-row-", ""));

/** Empties a field and writes into it. */
export async function write(
  user: UserEvent,
  label: string,
  text: string
): Promise<void> {
  await user.clear(field(label));
  await user.type(field(label), text);
}

export const readAgain = (user: UserEvent) =>
  user.click(screen.getByRole("button", { name: "Read the comments again" }));

let drawAgain: ReturnType<typeof render>["rerender"];

/** Opens the page. */
export function arrive(search = ""): UserEvent {
  arriveAt(`/admin/coord/overlord/training${search}`);
  drawAgain = render(<OverlordTrainingPage />).rerender;
  return userEvent.setup();
}

/** Opens the page, and waits until the comments and the records are read. */
export async function visit(search = ""): Promise<UserEvent> {
  const user = arrive(search);
  await waitFor(() => {
    expect(part("state").textContent).not.toContain("Reading what the runs");
    expect(screen.queryByText("Looking in the records…")).toBeNull();
  });
  // What an effect still has to do is done before this draws the page again.
  drawAgain(<OverlordTrainingPage />);
  return user;
}
