/**
 * The whole Rules page over two made-up documents. For tests only. It also stands
 * in for the server's routes, so a test imports it before everything else of these
 * pages.
 */

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect, vi } from "vitest";
import { fetchSpawnedAgent, spawnAgent } from "@/lib/api/operations/agents";
import {
  fetchOverlordActivity,
  type OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import { installMatchMedia, type MatchMediaStub } from "@/test/match-media";
import {
  activityOf,
  minutesAgo,
  NOW,
  ruleUse,
  sessionId,
} from "../../__fixtures__/activity";
import {
  clause,
  PREAMBLE,
  PROOF,
  RESTART_LEFT,
  RULES,
} from "../../_rules/__fixtures__/documents";
import { httpError } from "../../_rules/__fixtures__/fakeCoord";
import { arriveAt } from "../../_shared/__fixtures__/navigation";
import { readAs } from "../../_shared/__fixtures__/reader";
import { coord } from "../../_shared/__fixtures__/twoDocuments";
import OverlordRulesPage from "../page";

vi.mock("next/navigation", async () => {
  const { navigation } = await import("../../_shared/__fixtures__/navigation");
  return {
    ...navigation,
    useRouter: () => ({ push: pushed }),
    usePathname: () => "/admin/coord/overlord/rules",
  };
});
vi.mock("@/contexts/auth-context", async () => {
  const { reader } = await import("../../_shared/__fixtures__/reader");
  return { useAuth: reader.useAuth };
});
vi.mock("@/contexts/tenant-context", async () => {
  const { reader } = await import("../../_shared/__fixtures__/reader");
  const { useOptionalTenant } = reader;
  return { useOptionalTenant, useTenant: useOptionalTenant };
});
vi.mock("@/lib/api/operations/overlordActivity", async (original) => ({
  ...(await original<object>()),
  fetchOverlordActivity: vi.fn(),
}));
vi.mock("@/lib/api/operations/agents", () => ({
  spawnAgent: vi.fn(),
  fetchSpawnedAgent: vi.fn(),
}));
vi.mock("@/lib/api/operations/coordPromptDocuments", async () => {
  const { routes } = await import("../../_shared/__fixtures__/twoDocuments");
  return routes;
});

/** Gets every address to which the left menu leads. */
export const pushed = vi.fn();
/** What starts a session, and what says which one it is. */
export const spawned = vi.mocked(spawnAgent);
export const looked = vi.mocked(fetchSpawnedAgent);

/** Three headings; the second one holds the question with which the page opens. */
export const INTRODUCTION = PREAMBLE.replace(
  "### How is a stopped session judged?",
  `### Which sessions does it look at?
- which: Which ones?
### How is a stopped session judged?
- verdicts: What do the answers mean?`
);

export const ONLY_STOPPED = clause("only-stopped-sessions", {
  trigger: "It looks only at a session that has stopped",
  action: "It looks only at a session that has stopped",
  links: ["question:which", "agent 2026-12-24"],
});

export const FOUR_ANSWERS = clause("one-of-four-answers", {
  trigger: "Every look ends in one of four answers\nA session has stopped.",
  action: "It answers: work left, needs you, finished, or could not be read.",
  links: ["question:verdicts"],
});

/** What the runs of the last 30 days did; the last one read the first version. */
export function serveActivity(over: Partial<OverlordActivity> = {}): void {
  vi.mocked(fetchOverlordActivity).mockResolvedValue(
    activityOf([], {
      hours: 720,
      runs: [{ at: minutesAgo(12), rules: 1, comments: 1 }],
      rules_used: {
        [PROOF.clause_id]: ruleUse({
          decided: 41,
          finished: 12,
          kept_open: 23,
          wrong: 2,
        }),
      },
      ...over,
    })
  );
}

/** A decision for which no rule was there. */
export const noRuleFor = (id: string, missing: string) => ({
  id,
  session: { id: sessionId(7), coord_id: null, title: "Clean the disks" },
  at: minutesAgo(90),
  missing,
});

const PROJECT = "qontinui.active_tenant_id";
const AGENT = "11111111-2222-4333-8444-555555555555";
let project = 0;
let screenOf: MatchMediaStub;

/** Every test has a project of its own: what an earlier version read is kept. */
export function setUp(): void {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  screenOf = installMatchMedia(1280);
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
  project += 1;
  localStorage.setItem(PROJECT, `rules-${project}`);
  readAs("admin");
  coord.rules.serve(INTRODUCTION, [ONLY_STOPPED, FOUR_ANSWERS, ...RULES]);
  coord.comments.serve("The comments.", [RESTART_LEFT]);
  serveActivity();
  pushed.mockReset();
  spawned
    .mockReset()
    .mockImplementation(async () => Response.json({ agent_id: AGENT }));
  looked.mockReset().mockResolvedValue({
    worktrees: [{ agent_session_id: sessionId(3) }],
  } as Awaited<ReturnType<typeof fetchSpawnedAgent>>);
}

export function tearDown(): void {
  screenOf.restore();
  vi.useRealTimers();
}

export function setWidth(width: number): void {
  act(() => screenOf.setWidth(width));
}

/** The person was last here `minutes` ago. */
export function wasHere(minutes: number): void {
  localStorage.setItem(
    `qontinui.overlord.visit:${localStorage.getItem(PROJECT)}:rules:one`,
    JSON.stringify({ seen: minutesAgo(minutes), since: null })
  );
}

/** Coord did what the next write asks, and nobody hears of it. */
export function loseTheAnswer(to: "create" | "update"): void {
  coord.rules.failOnce(to, httpError(504), { applied: true });
  coord.rules.failOnce("read", httpError(504), { after: 1 });
}

/** The next session starts when the test calls what this gives back. */
export function slowComputer(): () => void {
  let start = () => {};
  spawned.mockReturnValueOnce(
    new Promise((resolve) => {
      start = () => resolve(Response.json({ agent_id: AGENT }));
    })
  );
  return () => start();
}

export const part = (id: string) => screen.getByTestId(`overlord-rules-${id}`);
export const maybe = (id: string) =>
  screen.queryByTestId(`overlord-rules-${id}`);
export const button = (name: string | RegExp) =>
  screen.getByRole("button", { name });
export const field = (label: string) => screen.getByLabelText(label);
/** What the page shows of an opened rule. */
export const opened = (id: string) => part(`opened-${id}`);
export const row = (id: string) => part(`row-${id}`);

/** The lists on the left, each with its number. */
export const headings = () =>
  screen
    .queryAllByTestId(/^overlord-rules-heading-/)
    .map((heading) => heading.textContent);

/** The lines under a question, or in a list: each title, and its mark. */
export const linesUnder = (question: string) =>
  within(screen.getByRole("region", { name: question }))
    .getAllByTestId(/^overlord-rules-row-/)
    .map((line) => line.textContent);

export const isBefore = (one: HTMLElement, other: HTMLElement) =>
  (one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

export const address = () => window.location.search;

export const TITLE = "In one sentence, what should it do?";
export const SAVED = "Saved. The next run reads it.";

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
  user.click(button("Read the rules again"));

/** Opens the page, and waits until the rules are read. */
export async function visit(search = ""): Promise<UserEvent> {
  arriveAt(`/admin/coord/overlord/rules${search}`);
  const { rerender } = render(<OverlordRulesPage />);
  await waitFor(() =>
    expect(part("state").textContent).not.toContain("Reading the rules")
  );
  // What an effect still has to do is done before this draws the page again.
  rerender(<OverlordRulesPage />);
  return userEvent.setup();
}

/** Opens the form of a rule that the address names. */
export async function edit(id: string): Promise<UserEvent> {
  const user = await visit(`?rule=${id}`);
  await user.click(part("edit"));
  return user;
}
