/**
 * The whole Activity page over made-up answers of coord. For tests only. It also
 * stands in for the server's routes, so a test imports it before everything else
 * of these pages.
 */

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect, vi } from "vitest";
import { spawnAgent } from "@/lib/api/operations/agents";
import {
  fetchOverlordActivity,
  type OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import {
  listOverlordInterventions,
  postOverlordLabel,
} from "@/lib/api/operations/overlordInterventions";
import { fetchRepos } from "@/lib/api/operations/repos";
import { installMatchMedia, type MatchMediaStub } from "@/test/match-media";
import type { ListName } from "../_lib/lists";
import { arriveAt } from "../_shared/__fixtures__/navigation";
import { readAs } from "../_shared/__fixtures__/reader";
import { coord } from "../_shared/__fixtures__/twoDocuments";
import { ACTIVITY_PAGE } from "../_shared/links";
import OverlordActivityPage from "../page";
import { NOW, decisionId } from "./activity";
import { wireDecision, wirePage } from "./record";

vi.mock("next/navigation", async () => {
  const { navigation } = await import("../_shared/__fixtures__/navigation");
  return navigation;
});
vi.mock("@/contexts/auth-context", async () => {
  const { reader } = await import("../_shared/__fixtures__/reader");
  return { useAuth: reader.useAuth };
});
vi.mock("@/contexts/tenant-context", async () => {
  const { reader } = await import("../_shared/__fixtures__/reader");
  return { useOptionalTenant: reader.useOptionalTenant };
});
vi.mock("@/lib/api/operations/overlordActivity", async (original) => ({
  ...(await original<object>()),
  fetchOverlordActivity: vi.fn(),
}));
vi.mock("@/lib/api/operations/overlordInterventions", () => ({
  listOverlordInterventions: vi.fn(),
  postOverlordLabel: vi.fn(),
}));
vi.mock("@/lib/api/operations/agents", () => ({ spawnAgent: vi.fn() }));
vi.mock("@/lib/api/operations/repos", () => ({ fetchRepos: vi.fn() }));
vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../_shared/__fixtures__/twoDocuments");
  return routes;
});

export const fetched = vi.mocked(fetchOverlordActivity);
export const listed = vi.mocked(listOverlordInterventions);
export const posted = vi.mocked(postOverlordLabel);
export const spawned = vi.mocked(spawnAgent);
/** The ids of the elements that the page scrolled to. */
export const scrolledTo = vi.fn();
let screenOf: MatchMediaStub;

/** From now on the server answers so. It lists the follow-ups only when asked. */
export function serve(activity: OverlordActivity): void {
  fetched.mockImplementation(async ({ hours, follow_ups }) => ({
    ...activity,
    hours,
    lines: activity.lines.filter((l) => follow_ups || l.group !== "follow_ups"),
  }));
}

/** An administrator, a desktop, a project that has no comments yet. */
export function setUp(): void {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  screenOf = installMatchMedia(1280);
  Element.prototype.scrollIntoView = function () {
    scrolledTo(this.id);
  };
  scrolledTo.mockReset();
  localStorage.clear();
  localStorage.setItem("qontinui.active_tenant_id", "t-page");
  readAs("admin");
  coord.rules.serve("The rules.", []);
  coord.comments.serve("The comments.", []);
  fetched.mockReset();
  listed.mockReset().mockResolvedValue(wirePage([wireDecision(1)]));
  posted.mockReset().mockImplementation(async () => ({
    recorded_at: new Date().toISOString(),
    note_stored: true,
  }));
  spawned
    .mockReset()
    .mockImplementation(async () => Response.json({ agent_id: "the-new-run" }));
  vi.mocked(fetchRepos)
    .mockReset()
    .mockResolvedValue({ repos: [{ repo: "example/shop" }] });
}

export function tearDown(): void {
  screenOf.restore();
  vi.useRealTimers();
}

export function setWidth(width: number): void {
  act(() => screenOf.setWidth(width));
}

const ID = "overlord-activity-";
export const part = (id: string) => screen.getByTestId(ID + id);
export const maybe = (id: string) => screen.queryByTestId(ID + id);

/** The lists on the page, from the top. */
export const lists = () =>
  screen
    .queryAllByTestId(new RegExp(`^${ID}group-`))
    .map(({ dataset }) => dataset.testid?.replace(`${ID}group-`, ""));
export const list = (name: ListName) => part(`group-${name}`);
export const rowsOf = (name: ListName) =>
  within(list(name)).queryAllByTestId(new RegExp(`^${ID}row-`));

/** The line of look `n`, and what it shows when it is open. */
export const row = (n: number) => part(`row-${decisionId(n)}`);
export const line = (n: number) => row(n).closest("li") as HTMLElement;
export const opened = (n: number) => part(`opened-${decisionId(n)}`);

export const isBefore = (one: HTMLElement, other: HTMLElement) =>
  (one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/** Opens the page at this address, and waits until it has an answer. */
export async function visit(address = ACTIVITY_PAGE): Promise<UserEvent> {
  arriveAt(address);
  const { rerender } = render(<OverlordActivityPage />);
  await waitFor(() =>
    expect(part("state").textContent).not.toContain("Reading")
  );
  // What an effect still has to do is done before this draws the page again.
  rerender(<OverlordActivityPage />);
  return userEvent.setup();
}

/** Opens line `n`, and waits until its record was read. */
export async function open(user: UserEvent, n: number): Promise<HTMLElement> {
  await user.click(row(n));
  await waitFor(() =>
    expect(opened(n).textContent).not.toContain("Reading the full record")
  );
  return opened(n);
}
