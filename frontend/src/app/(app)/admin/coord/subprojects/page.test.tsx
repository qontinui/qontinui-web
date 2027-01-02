/**
 * `/admin/coord/subprojects`: what waits for the operator, which plans have
 * stopped and what they are missing, and the way to the groups of sessions.
 * The groups themselves are tested in `_components/SessionGroups.test.tsx`.
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ask,
  daysAgo,
  listOf,
  NOW,
  row,
} from "@/components/admin/coord/plan-progress/testData";
import {
  Fails,
  httpClientOf,
  testServer,
  WAITS,
} from "@/components/admin/coord/plan-progress/testServer";
import type {
  PlanRow,
  StoppedGroup,
} from "@/components/admin/coord/plan-progress/types";

let server = testServer();
vi.mock("@/services/service-factory", async () => ({
  httpClient: httpClientOf(() => server),
}));

const fetchSubprojects = vi.fn();
vi.mock("@/lib/api/operations/coordSubprojects", () => ({
  fetchSubprojects: (...args: unknown[]) => fetchSubprojects(...args),
}));

// Next follows `history`: whoever reads the address renders again.
const address = vi.hoisted(() => new EventTarget());
vi.mock("next/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  const follow = (onChange: () => void) => {
    address.addEventListener("change", onChange);
    return () => address.removeEventListener("change", onChange);
  };
  return {
    useSearchParams: () => {
      const search = useSyncExternalStore(follow, () => window.location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
    useRouter: () => ({
      replace: (to: string) => window.history.replaceState(null, "", to),
    }),
    usePathname: () => "/admin/coord/subprojects",
  };
});
for (const name of ["pushState", "replaceState"] as const) {
  const original = window.history[name].bind(window.history);
  window.history[name] = (...args) => {
    original(...args);
    address.dispatchEvent(new Event("change"));
  };
}
vi.mock("next/link", () => ({
  default: ({
    href,
    onClick,
    ...rest
  }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a
      href={href}
      {...rest}
      onClick={(e) => {
        e.preventDefault();
        onClick?.(e);
        // With the key held the browser opens another tab.
        if (!e.ctrlKey) window.history.pushState(null, "", href);
      }}
    />
  ),
}));

import CoordSubprojectsPage from "./page";

const PAGE = "/admin/coord/subprojects";

const left = (names: string[], confirmed: number): PlanRow["phases"] => ({
  read_at: daysAgo(0),
  declared: confirmed + names.length,
  confirmed,
  left_count: names.length,
  left: names.slice(0, 3).map((name, i) => ({
    number: confirmed + i + 1,
    label: null,
    name: `Phase ${confirmed + i + 1}: ${name}`,
  })),
  partial: false,
});

function some(
  n: number,
  name: string,
  group: StoppedGroup,
  more: Partial<PlanRow> = {}
): PlanRow[] {
  return Array.from({ length: n }, (_, i) =>
    row({
      slug: `${name}-${i + 1}`,
      title: `Plan: ${name} ${i + 1}`,
      group,
      ...more,
    })
  );
}

const UNREAD = { phases: null, pull_requests_landed: null };

/** Every section once: 18 plans. */
const STOPPED = [
  ...some(7, "Nearly", "one_phase_left", { phases: left(["The proof"], 3) }),
  ...some(4, "Halfway", "several_phases_left"),
  ...some(1, "Untouched", "nothing_confirmed", {
    phases: left(["The start", "The rest"], 0),
  }),
  ...some(1, "Loose", "no_phases", { phases: left([], 0) }),
  ...some(1, "Dark", "could_not_read", {
    ...UNREAD,
    progress: "could_not_read",
  }),
  ...some(2, "Done", "only_needs_closing", { phases: left([], 4) }),
  ...some(2, "Claimed", "one_phase_left", {
    document_status: "SHIPPED 2026-12-01",
  }),
];

const asking = (slug: string, days: number, more: Partial<PlanRow> = {}) =>
  row({
    slug,
    title: `Plan: ${slug}`,
    group: null,
    class: "waiting_on_gate",
    asks: [
      ask({ text: `May ${slug} go on?`, gate_id: slug, since: daysAgo(days) }),
    ],
    ...more,
  });
const ASKING = [
  asking("First", 9, {
    asks: [
      ask({
        kind: "question",
        text: "Which of the two?",
        question_id: "q-1",
        since: daysAgo(9),
      }),
      ask({ since: daysAgo(1) }),
    ],
  }),
  asking("Second", 6),
  asking("Third", 5),
  asking("Fourth", 4),
  asking("Fifth", 3),
];

const counts = {
  stopped: STOPPED.length,
  ends_without_restart: 1,
  needs_operator: ASKING.length,
};

/** Coord serves its lists, and every one of them holds plans. */
function full() {
  return testServer({
    lists: {
      stopped: listOf("stopped", STOPPED, { counts }),
      needs_operator: listOf("needs_operator", ASKING, { counts }),
      ends_without_restart: listOf(
        "ends_without_restart",
        [
          row({
            slug: "later",
            title: "Plan: Later",
            group: null,
            class: "waiting_on_gate",
            waits_count: 2,
          }),
        ],
        { counts, left_out: 3 }
      ),
    },
    blocked: [
      { slug: "stuck", title: "Plan: Stuck", status: "blocked" },
      { slug: "resumes", title: "Plan: Resumes", status: "blocked" },
      { slug: "lost", title: "Plan: Lost", status: "blocked" },
    ],
    byName: [
      row({
        slug: "stuck",
        title: "Plan: Stuck",
        status: "blocked",
        class: "blocked_on_dependency",
        group: null,
      }),
      row({
        slug: "resumes",
        starts_next: true,
        status: "blocked",
        class: "blocked_on_dependency",
        group: null,
      }),
    ],
    others: {
      stuck: {
        work_unit: { slug: "stuck" },
        recent_history: [
          {
            to_status: "blocked",
            reason: "The old runner cannot be reached from here.",
            transitioned_at: daysAgo(3),
          },
        ],
      },
    },
  });
}

async function open(at = "") {
  window.history.replaceState(null, "", `${PAGE}${at}`);
  const view = render(<CoordSubprojectsPage />);
  await waitFor(() =>
    expect(strip()).not.toHaveTextContent("Reading which plans")
  );
  return view;
}

const strip = () => screen.getByTestId("coord-subprojects-plans-strip");
const page = () => screen.getByTestId("coord-subprojects-plans");
const refresh = () =>
  act(async () => {
    fireEvent.click(screen.getByTestId("coord-subprojects-plans-refresh"));
  });
const section = (list: string) => screen.findByTestId(`coord-plans-${list}`);
const sections = () =>
  [...document.querySelectorAll("section[data-testid^=coord-plans-]")].map(
    (s) => s.getAttribute("data-testid")?.replace("coord-plans-", "")
  );
const linesIn = (node: HTMLElement) =>
  within(node).queryAllByTestId("coord-plan-line");
const tab = (view: string) =>
  screen.getByTestId(`coord-subprojects-view-${view}`);
const pressed = () =>
  [...document.querySelectorAll("[data-testid^=coord-subprojects-view-]")]
    .filter((b) => b.getAttribute("aria-pressed") === "true")
    .map((b) => b.textContent);
const search = (words: string) =>
  fireEvent.change(screen.getByTestId("coord-subprojects-plans-search"), {
    target: { value: words },
  });
const askedFor = (part: string) =>
  server.asked.filter((url) => url.includes(part)).length;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  server = full();
  fetchSubprojects.mockReset();
  fetchSubprojects.mockResolvedValue({ items: [], total: 12 });
});

describe("the overview", () => {
  it("says how many plans wait for him and how many have stopped", async () => {
    await open();
    expect(strip()).toHaveAttribute("data-health-level", "red");
    expect(strip()).toHaveTextContent(
      "5 plans wait for you. 18 have stopped, and nothing is set to start them."
    );
    expect(strip()).toHaveTextContent(
      "4 of them may need no more work: 2 only need closing, and 2 say in their own text that they are finished or replaced."
    );
    expect(strip()).toHaveTextContent(
      "What 1 of them is missing could not be read."
    );
    expect(strip()).toHaveTextContent("Read just now.");
    expect(pressed()).toEqual(["Overview"]);
    expect(tab("needs_you")).toHaveTextContent("Need you5");
    expect(tab("stopped")).toHaveTextContent("Stopped18");
    expect(tab("groups")).toHaveTextContent("Session groups12 stalled");
  });

  it("starts with what waits for him, and then the plans by what they miss", async () => {
    await open();
    await section("ends_after_wait");
    await section("blocked");
    await section("needs_you");
    expect(sections()).toEqual([
      "needs_you",
      "blocked",
      "one_left",
      "several_left",
      "none_confirmed",
      "no_phases",
      "could_not_read",
      "needs_closing",
      "say_finished",
      "ends_after_wait",
    ]);
  });

  it("shows the first plans of a section and leads to all of them", async () => {
    await open();
    const nearly = await section("one_left");
    expect(linesIn(nearly)).toHaveLength(5);
    expect(nearly).toHaveTextContent(
      "It may be done: a check or a decision leaves no pull request."
    );
    fireEvent.click(
      within(nearly).getByRole("link", {
        name: "See all 7: One phase not confirmed",
      })
    );
    expect(window.location.search).toBe("?show=one_left");
    expect(sections()).toEqual(["one_left"]);
    const whole = await section("one_left");
    expect(linesIn(whole)).toHaveLength(7);
    // The link that was pressed is gone: a keyboard goes on at the list.
    expect(whole).toHaveFocus();
    expect(whole).toHaveAccessibleName("One phase not confirmed");
    expect(pressed()).toEqual(["One phase not confirmed7"]);
  });

  it("stays where it is when a list is opened in another tab", async () => {
    await open();
    const link = await screen.findByRole("link", { name: /^See all 7: / });
    fireEvent.click(link, { ctrlKey: true });
    fireEvent.click(tab("stopped"));
    expect(await section("stopped")).not.toHaveFocus();
  });

  it("does not hide one plan alone behind a link", async () => {
    await open();
    const halfway = await section("several_left");
    expect(linesIn(halfway)).toHaveLength(4);
    expect(within(halfway).queryByRole("link")).toBeNull();
  });

  it("has as many plans in its sections as have stopped", async () => {
    await open();
    await section("say_finished");
    const held = sections().filter(
      (id) => !["needs_you", "blocked", "ends_after_wait"].includes(id ?? "")
    );
    let sum = 0;
    for (const id of held) {
      const node = await section(id ?? "");
      const all = within(node).queryByText(/^See all/);
      sum += all
        ? Number(all.textContent?.replace("See all ", ""))
        : linesIn(node).length;
    }
    expect(sum).toBe(18);
  });

  it("opens a line in place: how the plan stands, what is missing, its page", async () => {
    await open();
    const [line] = linesIn(await section("one_left"));
    expect(line).toHaveTextContent("Nearly 1");
    expect(line).toHaveTextContent("3 of 4 phases");
    expect(line).toHaveTextContent("Phase 4: The proof");
    expect(line).toHaveTextContent("changed 28d ago");
    fireEvent.click(within(line!).getByRole("button"));
    expect(line).toHaveTextContent(
      "Nothing has changed for 28 days, and nothing is set to start it."
    );
    expect(line).toHaveTextContent("Repository: qontinui-coord");
    expect(within(line!).getByRole("link")).toHaveAttribute(
      "href",
      "/admin/coord/subprojects/Nearly-1"
    );
  });

  it("names several missing phases one by one, and a single one only once", async () => {
    await open();
    const [nearly] = linesIn(await section("one_left"));
    fireEvent.click(within(nearly!).getByRole("button"));
    expect(nearly).toHaveTextContent("Missing: phase 4, The proof.");
    expect(nearly).not.toHaveTextContent("Not confirmed:");
    const [halfway] = linesIn(await section("several_left"));
    fireEvent.click(within(halfway!).getByRole("button"));
    expect(halfway).toHaveTextContent("Not confirmed:");
    expect(within(halfway!).getAllByRole("listitem")).toHaveLength(3);
  });

  it("explains on a press what stopped means, in coord's words", async () => {
    await open();
    expect(screen.queryByTestId("coord-subprojects-stopped-rule")).toBeNull();
    fireEvent.click(screen.getByText("What does “stopped” mean?"));
    expect(
      screen.getByTestId("coord-subprojects-stopped-rule")
    ).toHaveTextContent(
      "A plan has stopped when nothing changed on it for 14 days."
    );
  });

  it("is calm when nothing waits and nothing stopped", async () => {
    const none = { stopped: 0, ends_without_restart: 0, needs_operator: 0 };
    server = testServer({
      lists: {
        stopped: listOf("stopped", [], { counts: none }),
        needs_operator: listOf("needs_operator", [], { counts: none }),
        ends_without_restart: listOf("ends_without_restart", [], {
          counts: none,
        }),
      },
      byName: [],
    });
    await open();
    await waitFor(() => expect(sections()).toEqual([]));
    expect(strip()).toHaveAttribute("data-health-level", "neutral");
    expect(strip()).toHaveTextContent(
      "No plan waits for you, and none has stopped."
    );
    for (const list of Object.keys(server.lists) as (keyof typeof none)[])
      server.lists[list as "stopped"] = new Fails(502);
    await refresh();
    expect(strip()).toHaveAttribute("data-health-level", "amber");
  });

  it("names the blocked plans on every list, not only on its first view", async () => {
    await open("?show=one_left");
    await waitFor(() => expect(strip()).toHaveTextContent(/blocked/));
  });

  it("says on every list that the blocked plans could not be read", async () => {
    const none = { stopped: 0, ends_without_restart: 0, needs_operator: 0 };
    server.lists = {
      stopped: listOf("stopped", [], { counts: none }),
      needs_operator: listOf("needs_operator", [], { counts: none }),
      ends_without_restart: listOf("ends_without_restart", [], {
        counts: none,
      }),
    };
    server.blocked = new Fails(502);
    await open("?show=one_left");
    await waitFor(() =>
      expect(strip()).toHaveTextContent(
        "Whether plans are blocked could not be read."
      )
    );
    expect(strip()).toHaveAttribute("data-health-level", "amber");
  });

  it("is not calm over a blocked plan that nothing starts", async () => {
    const none = { stopped: 0, ends_without_restart: 0, needs_operator: 0 };
    server.lists = {
      stopped: listOf("stopped", [], { counts: none }),
      needs_operator: listOf("needs_operator", [], { counts: none }),
      ends_without_restart: listOf("ends_without_restart", [], {
        counts: none,
      }),
    };
    await open();
    await waitFor(() =>
      expect(strip()).toHaveTextContent(
        "1 plan is blocked, and nothing is set to start it."
      )
    );
    expect(strip()).toHaveAttribute("data-health-level", "red");
  });
});

describe("plans of which it is not known whether they have stopped", () => {
  it("are said beside the number, which then is the least there can be", async () => {
    const some = full();
    some.lists.stopped = listOf("stopped", STOPPED, { counts, left_out: 3 });
    server = some;
    await open("?show=stopped");
    expect(strip()).toHaveTextContent(
      `At least ${counts.stopped} have stopped`
    );
    expect(tab("stopped")).toHaveTextContent(`Stopped${counts.stopped}+`);
    expect(page()).toHaveTextContent(
      "3 more plans may belong here: whether a pull request of them is open is not known."
    );
  });
});

describe("the plans that wait for him", () => {
  it("say what they ask, for how long, and lead to exactly that", async () => {
    await open();
    const entries = within(await section("needs_you")).getAllByTestId(
      "coord-plan-needs-you"
    );
    expect(entries).toHaveLength(3);
    const [first, second] = entries;
    expect(first).toHaveTextContent("Which of the two?");
    expect(first).toHaveTextContent("waiting for 9 days · 1 more");
    expect(
      within(first!)
        .getAllByRole("link")
        .map((a) => [a.textContent, a.getAttribute("href")])
    ).toEqual([
      ["First", "/admin/coord/subprojects/First"],
      ["Answer", "/admin/coord/questions/q-1"],
    ]);
    expect(
      within(second!).getByRole("link", { name: "Open the approval: Second" })
    ).toHaveAttribute("href", "/admin/coord/gates?gate=Second");
  });

  it("have a list of their own", async () => {
    await open("?show=needs_you");
    const list = await section("needs_you");
    await waitFor(() =>
      expect(within(list).getAllByTestId("coord-plan-needs-you")).toHaveLength(
        5
      )
    );
    expect(pressed()).toEqual(["Need you5"]);
  });
});

describe("a question to him", () => {
  it("is shown without what stands around it", async () => {
    const around = "The disk of that computer is full again. ".repeat(12);
    server.lists.needs_operator = listOf("needs_operator", [
      asking("First", 9, {
        asks: [ask({ text: `May the old logs be deleted? ${around}` })],
      }),
    ]);
    await open();
    const list = await section("needs_you");
    expect(list).toHaveTextContent("May the old logs be deleted?");
    expect(list).not.toHaveTextContent("is full again");
  });
});

describe("how many plans wait for him", () => {
  it("is the number of those shown, also when coord counted earlier", async () => {
    server.lists.stopped = listOf("stopped", STOPPED, {
      counts: { ...counts, needs_operator: 3 },
    });
    await open();
    await section("needs_you");
    await waitFor(() =>
      expect(tab("needs_you")).toHaveTextContent("Need you5")
    );
    expect(strip()).toHaveTextContent("5 plans wait for you.");
  });

  it("is taken from the newest answer that says it", async () => {
    await open();
    await section("needs_you");
    await waitFor(() =>
      expect(tab("needs_you")).toHaveTextContent("Need you5")
    );
    fireEvent.click(tab("stopped"));
    server.lists.stopped = listOf("stopped", STOPPED, {
      counts: { ...counts, needs_operator: 3 },
    });
    await refresh();
    await waitFor(() =>
      expect(tab("needs_you")).toHaveTextContent("Need you3")
    );
    expect(strip()).toHaveTextContent("3 plans wait for you.");
  });

  it("is coord's newer count until rows that are an hour old were read again", async () => {
    await open();
    await section("needs_you");
    await waitFor(() =>
      expect(tab("needs_you")).toHaveTextContent("Need you5")
    );
    fireEvent.click(tab("stopped"));
    vi.setSystemTime(NOW + 3_600_000);
    server.lists.stopped = listOf("stopped", STOPPED, {
      counts: { ...counts, needs_operator: 3 },
    });
    await refresh();
    server.lists.needs_operator = WAITS;
    fireEvent.click(tab("overview"));
    await section("needs_you");
    expect(tab("needs_you")).toHaveTextContent("Need you3");
  });

  it("says nothing of an earlier read when there was none", async () => {
    server.lists.stopped = new Fails(502);
    server.lists.needs_operator = new Fails(502);
    await open();
    expect(tab("needs_you")).toHaveTextContent(/^Need you–$/);
  });

  it("holds a plan whose question could not be read", async () => {
    server.lists.needs_operator = listOf(
      "needs_operator",
      [asking("Silent", 2, { asks: null })],
      { counts }
    );
    await open();
    const silent = await screen.findByTestId("coord-plan-needs-you");
    expect(silent).toHaveTextContent("SilentWhat it asks could not be read.");
  });
});

describe("the blocked plans", () => {
  it("are those that nothing is set to start, each with its reason", async () => {
    await open();
    const blocked = await section("blocked");
    await waitFor(() =>
      expect(blocked).toHaveTextContent(
        "Coord's note: “The old runner cannot be reached from here.”"
      )
    );
    expect(linesIn(blocked)).toHaveLength(1);
    expect(blocked).toHaveTextContent("Stuck");
    expect(blocked).toHaveTextContent("blocked 3d ago");
    expect(blocked).toHaveTextContent(
      "For 1 more blocked plan it is not known whether something is set to start it."
    );
  });
});

describe("the order of the blocked plans", () => {
  it("is the newest change first, and each of the first has its reason", async () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    server.blocked = names.map((slug) => ({ slug, status: "blocked" }));
    server.byName = names.map((slug, i) =>
      row({
        slug,
        title: `Plan: ${slug}`,
        group: null,
        class: "blocked_on_dependency",
        status: "blocked",
        last_change: { at: daysAgo(20 - i), kind: "status" },
      })
    );
    server.others = Object.fromEntries(
      names.map((slug) => [
        slug,
        {
          work_unit: { slug },
          recent_history: [
            { to_status: "blocked", reason: `Because of ${slug}` },
          ],
        },
      ])
    );
    await open();
    await waitFor(async () =>
      expect(
        linesIn(await section("blocked")).map(
          (line) => line.textContent?.match(/Because of \w/)?.[0]
        )
      ).toEqual(["Because of f", "Because of e"])
    );
    // Each reason is a read of its own: one more than is shown, not all.
    expect(names.filter((n) => askedFor(`plans/${n}`) > 0)).toEqual([
      "d",
      "e",
      "f",
    ]);
  });
});

describe("one list", () => {
  it("shows fifty plans first and more on a press", async () => {
    const many = some(75, "Many", "one_phase_left");
    server.lists.stopped = listOf("stopped", many);
    await open("?show=stopped");
    const list = await section("stopped");
    expect(linesIn(list)).toHaveLength(50);
    expect(list).toHaveTextContent("50 of 75 plans shown");
    fireEvent.click(within(list).getByText("Show 20 more"));
    expect(linesIn(list)).toHaveLength(70);
    expect(list).toHaveTextContent("70 of 75 plans shown");
    fireEvent.click(within(list).getByText("Show 5 more"));
    expect(linesIn(list)).toHaveLength(75);
    // The button is gone: a keyboard goes on at the first new line.
    expect(linesIn(list)[70]).toContainElement(
      document.activeElement as HTMLElement
    );
  });

  it("does not take the focus when the page opens with it", async () => {
    await open("?show=one_left");
    expect(await section("one_left")).not.toHaveFocus();
  });

  it("says so when it holds no plan any more", async () => {
    await open("?show=still_reading");
    expect(await section("still_reading")).toHaveTextContent(
      "No plan is in this list now."
    );
  });

  it("names the plans that coord leaves out of it", async () => {
    await open("?show=ends_after_wait");
    await waitFor(() =>
      expect(
        screen.getByTestId("coord-plans-ends_after_wait")
      ).toHaveTextContent(
        "3 more plans may belong here: whether a pull request of them is open is not known."
      )
    );
  });

  it("shows what coord leaves out also when it holds no plan", async () => {
    server.lists.ends_without_restart = listOf("ends_without_restart", [], {
      counts,
      left_out: 3,
    });
    await open();
    const later = await section("ends_after_wait");
    await waitFor(() =>
      expect(later).toHaveTextContent("3 more plans may belong here")
    );
    fireEvent.click(tab("stopped"));
    window.history.replaceState(null, "", `${PAGE}?show=ends_after_wait`);
    await waitFor(async () =>
      expect(await section("ends_after_wait")).toHaveTextContent(
        /^3 more plans may belong here: [^.]*\.$/
      )
    );
  });

  it("is a step of its own for the Back button, and typing is none", async () => {
    await open();
    const steps = window.history.length;
    fireEvent.click(tab("stopped"));
    expect(window.history.length).toBe(steps + 1);
    search("nearly");
    await screen.findByTestId("coord-plans-found");
    expect(window.location.search).toBe("?show=stopped&q=nearly");
    expect(window.history.length).toBe(steps + 1);
  });

  it("is no second step when its tab is pressed again", async () => {
    await open("?show=stopped");
    const steps = window.history.length;
    fireEvent.click(tab("stopped"));
    expect(window.history.length).toBe(steps);
  });

  it("is left for another one by a press on its tab", async () => {
    await open("?show=one_left&q=Nearly");
    fireEvent.click(tab("stopped"));
    expect(window.location.search).toBe("?show=stopped");
    fireEvent.click(tab("overview"));
    expect(window.location.search).toBe("");
  });
});

describe("a search", () => {
  it("finds plans of every list and says how each stands", async () => {
    await open();
    await section("ends_after_wait");
    search("nearly 1");
    const found = await screen.findByTestId("coord-plans-found");
    expect(window.location.search).toBe("?q=nearly+1");
    // Three more may belong to one of the lists.
    expect(found).toHaveTextContent("1 plan found so far.");
    expect(linesIn(found)[0]).toHaveTextContent("Stopped");
    search("later");
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-found")).toHaveTextContent(
        "Waits, then stops"
      )
    );
    expect(sections()).toEqual(["found"]);
  });

  it("offers the same words on the page of all plans when it finds none", async () => {
    await open("?q=no+such%20plan");
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-found")).toHaveTextContent(
        "No plan that was read so far has these words."
      )
    );
    expect(
      screen.getByRole("link", { name: "Search all plans for “no such plan”" })
    ).toHaveAttribute("href", "/admin/coord/plans?q=no%20such%20plan");
  });

  it("does not say that there is none while a part was not read", async () => {
    server.lists.needs_operator = new Fails(502);
    await open("?q=cats");
    expect(screen.getByTestId("coord-plans-found")).toHaveTextContent(
      "No plan that was read so far has these words."
    );
  });

  it("does not say so about one list either before it was read", async () => {
    server.lists.needs_operator = WAITS;
    await open("?show=needs_you&q=zebra");
    expect(await screen.findByTestId("coord-plans-found")).toHaveTextContent(
      "No plan that was read so far has these words."
    );
  });

  it("is dropped by a press on a tab, also before it was applied", async () => {
    await open();
    search("nearly");
    fireEvent.click(tab("stopped"));
    await act(() => new Promise((done) => setTimeout(done, 400)));
    expect(window.location.search).toBe("?show=stopped");
    expect(screen.getByTestId("coord-subprojects-plans-search")).toHaveValue(
      ""
    );
  });

  it("finds a question, and the reason of a blocked plan", async () => {
    await open("?q=which+of+the+two");
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-found")).toHaveTextContent("First")
    );
    search("old runner");
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-found")).toHaveTextContent("Stuck")
    );
    const [line] = linesIn(screen.getByTestId("coord-plans-found"));
    expect(line).toHaveTextContent("Blocked");
    expect(line?.querySelector("[data-attention=author]")).not.toBeNull();
  });

  it("keeps the questions and their buttons in the list of them", async () => {
    await open("?show=needs_you&q=second");
    const found = await screen.findByTestId("coord-plans-found");
    await waitFor(() => expect(found).toHaveTextContent("May Second go on?"));
    expect(within(found).getAllByTestId("coord-plan-needs-you")).toHaveLength(
      1
    );
    expect(
      within(found).getByRole("link", { name: "Open the approval: Second" })
    ).toBeVisible();
    expect(tab("needs_you")).toHaveTextContent(
      "All plans of the list, not only those that were found."
    );
  });

  it("says so when it cannot have found all", async () => {
    server.lists.needs_operator = new Fails(502);
    await open("?q=nearly");
    expect(await screen.findByTestId("coord-plans-found")).toHaveTextContent(
      "7 plans found so far."
    );
  });

  it("knows that it found all where every list is whole", async () => {
    const list = server.lists.ends_without_restart;
    server.lists.ends_without_restart = { ...(list as object), left_out: 0 };
    server.blocked = server.blocked.filter((p) => p.slug === "stuck");
    await open("?q=nearly+1");
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-found")).toHaveTextContent(
        "1 plan found."
      )
    );
  });

  it("stays inside the list that is open", async () => {
    await open("?show=several_left&q=1");
    const found = screen.getByTestId("coord-plans-found");
    expect(found).toHaveTextContent("1 plan found.");
    expect(found).toHaveTextContent("Halfway 1");
  });
});

describe("a part that could not be read", () => {
  it("says so and leaves the others", async () => {
    server.lists.needs_operator = new Fails(502);
    server.blocked = new Fails(500);
    await open();
    await waitFor(async () =>
      expect(await section("needs_you")).toHaveTextContent(
        "This list could not be read."
      )
    );
    expect(await section("blocked")).toHaveTextContent(
      "This list could not be read."
    );
    expect(linesIn(await section("one_left"))).toHaveLength(5);
    // Coord counted them in the other answer.
    expect(tab("needs_you")).toHaveTextContent("Need you5");
  });

  it("is not taken for an empty list of stopped plans", async () => {
    server.lists.stopped = new Fails(500);
    await open();
    await waitFor(() =>
      expect(strip()).toHaveAttribute("data-health-level", "red")
    );
    expect(strip()).toHaveTextContent(
      "5 plans wait for you. How many plans have stopped is not known: the list could not be read."
    );
    // What is known of the others stands there all the same.
    await waitFor(() =>
      expect(strip()).toHaveTextContent(
        "1 plan is blocked, and nothing is set to start it."
      )
    );
    expect(tab("stopped")).toHaveTextContent("Stopped–");
    expect(await section("stopped")).toHaveTextContent(
      "This list could not be read."
    );
    expect(await section("needs_you")).toHaveTextContent("Which of the two?");
  });

  it("keeps the last good answer when a refresh fails, and says so", async () => {
    await open();
    server.lists.stopped = new Fails(502);
    await refresh();
    expect(strip()).toHaveTextContent(
      "This may be out of date: the last refresh failed. It was read at 12:00."
    );
    expect(linesIn(await section("one_left"))).toHaveLength(5);
  });

  it.each(["", "?show=stopped", "?show=one_left"])(
    "says only once that the stopped plans may be out of date (%s)",
    async (query) => {
      await open(query);
      server.lists.stopped = new Fails(502);
      await refresh();
      expect(strip()).toHaveTextContent("This may be out of date");
      expect(page().textContent?.match(/out of date/g)).toHaveLength(1);
    }
  );

  it("takes coord's newer count for a list that failed", async () => {
    await open();
    await section("needs_you");
    server.lists.needs_operator = new Fails(502);
    server.lists.stopped = listOf("stopped", STOPPED, {
      counts: { ...counts, needs_operator: 3 },
    });
    await refresh();
    expect(strip()).toHaveTextContent("3 plans wait for you.");
    expect(tab("needs_you")).toHaveTextContent("Need you3");
  });

  it("says on its tab that the number is an earlier one", async () => {
    await open();
    expect(tab("stopped")).not.toHaveTextContent("earlier read");
    server.lists.stopped = new Fails(502);
    await refresh();
    expect(tab("stopped")).toHaveTextContent(
      "From an earlier read: the last refresh failed."
    );
  });

  it("says beside another list that it may be out of date", async () => {
    await open();
    await section("blocked");
    server.lists.needs_operator = new Fails(502);
    server.lists.ends_without_restart = new Fails(502);
    server.blocked = new Fails(502);
    await refresh();
    for (const list of ["needs_you", "blocked", "ends_after_wait"]) {
      const late = await section(list);
      expect(late).toHaveTextContent("This may be out of date.");
      expect(late).toHaveTextContent(/See all|ago|waiting for/);
    }
    expect(strip()).not.toHaveTextContent("out of date");
  });

  it("cannot tell which say they are finished without the plan library", async () => {
    server.lists.stopped = listOf(
      "stopped",
      STOPPED.map((r) => ({ ...r, document_status: null })),
      { counts, document_status_read: false }
    );
    await open();
    await section("one_left");
    expect(sections()).not.toContain("say_finished");
    expect(strip()).toHaveTextContent(
      "Plans that say they are finished or replaced could not be told apart."
    );
  });
});

describe("while coord still reads how far the plans are", () => {
  it("shows its numbers as the least, and its own section for the rest", async () => {
    server.lists.stopped = listOf(
      "stopped",
      [
        ...STOPPED,
        ...some(2, "Pending", "not_read_yet", {
          ...UNREAD,
          progress: "not_read_yet",
        }),
      ],
      {
        counts: { ...counts, stopped: 20 },
        progress_known: { plans: 20, known: 18, reading: true },
      }
    );
    await open();
    expect(strip()).toHaveTextContent(
      "Coord is still reading how far 2 of them are. This page asks again every 30 seconds."
    );
    expect(await section("one_left")).toHaveTextContent("See all 7+");
    expect(linesIn(await section("still_reading"))).toHaveLength(2);
  });

  it("has no number before the first answer", async () => {
    server.lists.stopped = WAITS;
    server.lists.needs_operator = WAITS;
    fetchSubprojects.mockReturnValue(new Promise(() => {}));
    window.history.replaceState(null, "", PAGE);
    render(<CoordSubprojectsPage />);
    expect(strip()).toHaveAttribute("data-health-level", "neutral");
    expect(strip()).toHaveTextContent("Reading which plans have stopped…");
    for (const view of ["needs_you", "stopped", "groups"])
      expect(tab(view)).toHaveTextContent(/–$/);
  });
});

describe("where coord answers its lists with a 404", () => {
  const unit = (slug: string, days: number) => ({
    slug,
    title: `Plan: ${slug}`,
    last_recorded_change_at: daysAgo(days),
  });
  beforeEach(() => {
    server = testServer({
      projectState: {
        on_track: {
          state: "read",
          totals: { classes: { stalled: 523 } },
          groups: [
            {
              key: "qontinui-web",
              kind: "repo",
              classes: {},
              named: {
                stalled: {
                  units: [unit("old", 60), unit("older", 70)],
                  omitted: 9,
                },
                waiting_on_gate: null,
              },
            },
            {
              key: null,
              kind: "unattributed_repo",
              classes: {},
              named: {
                stalled: { units: [unit("lonely", 80)], omitted: 0 },
              },
            },
          ],
        },
      },
      blocked: [{ slug: "stuck", title: "Plan: Stuck", status: "blocked" }],
    });
  });

  it("leads to those that are known, and does not call them all", async () => {
    const { groups } = (
      server.projectState as {
        on_track: { groups: { named: { stalled: { units: unknown[] } } }[] };
      }
    ).on_track;
    groups[0]!.named.stalled.units = [61, 62, 63, 64, 65].map((days) =>
      unit(`old-${days}`, days)
    );
    await open();
    const stopped = await section("stopped");
    expect(
      within(stopped).getByRole("link", { name: /^See these 6: / })
    ).toHaveTextContent("See these 6");
  });

  it("shows the oldest of each repository and says what they are", async () => {
    await open();
    expect(strip()).toHaveTextContent(
      "523 plans have stopped, and nothing is set to start them."
    );
    expect(strip()).toHaveTextContent(
      "How many plans wait for you is not known here. Look at Gates and Questions."
    );
    await section("blocked");
    expect(sections()).toEqual(["blocked", "stopped"]);
    const stopped = await section("stopped");
    expect(stopped).toHaveTextContent("The oldest change comes first.");
    expect(stopped).toHaveTextContent(
      "Only 3 of 523 are known here: the 2 oldest of each repository. They are the oldest, not the most important."
    );
    expect(linesIn(stopped).map((l) => l.textContent)).toEqual([
      "Lonelychanged 80d ago",
      "Olderqontinui-webchanged 70d ago",
      "Oldqontinui-webchanged 60d ago",
    ]);
    expect(tab("needs_you")).toHaveTextContent("Need you–");
    const blocked = await section("blocked");
    expect(blocked).toHaveTextContent(
      "Whether something is set to start them is not known here."
    );
    expect(blocked).not.toHaveTextContent("nothing is set to start");
    expect(strip()).not.toHaveTextContent("blocked");
  });

  it("says only once that they may be out of date", async () => {
    await open();
    await section("stopped");
    server.projectState = new Fails(502);
    await refresh();
    expect(strip()).toHaveTextContent("This may be out of date");
    expect(page().textContent?.match(/out of date/g)).toHaveLength(1);
  });

  it("finds a blocked plan by its reason, also one that is not shown", async () => {
    const names = ["a", "b", "c", "d", "e", "f"];
    server.blocked = names.map((slug) => ({ slug, status: "blocked" }));
    server.others = {
      f: {
        work_unit: { slug: "f" },
        recent_history: [{ to_status: "blocked", reason: "The zebra is ill" }],
      },
    };
    await open();
    await section("blocked");
    search("zebra");
    const found = await screen.findByTestId("coord-plans-found");
    // The reasons of the others could not be read, so there may be more.
    await waitFor(() =>
      expect(found).toHaveTextContent("1 plan found so far.")
    );
  });

  it("says where to look for what waits for him", async () => {
    await open("?show=needs_you");
    const list = await section("needs_you");
    await waitFor(() =>
      expect(list).toHaveTextContent(
        "Which plans belong here is not known yet. Look at Gates and Questions."
      )
    );
  });
});

describe("the session groups", () => {
  it("keep the keyboard on the pressed tab, there and back", async () => {
    await open();
    tab("groups").focus();
    fireEvent.click(tab("groups"));
    await screen.findByTestId("coord-subprojects-strip");
    expect(tab("groups")).toHaveFocus();
    tab("overview").focus();
    fireEvent.click(tab("overview"));
    expect(strip()).toBeVisible();
    expect(tab("overview")).toHaveFocus();
  });

  it("are counted again by the refresh button, and a kept number says so", async () => {
    await open();
    await waitFor(() => expect(tab("groups")).toHaveTextContent("12 stalled"));
    const before = fetchSubprojects.mock.calls.length;
    fetchSubprojects.mockRejectedValue(new TypeError("Failed to fetch"));
    await refresh();
    expect(fetchSubprojects.mock.calls.length).toBeGreaterThan(before);
    expect(tab("groups")).toHaveTextContent("12 stalled");
    expect(tab("groups")).toHaveTextContent(
      "From an earlier read: the last refresh failed."
    );
  });

  it("open with those that have stopped", async () => {
    await open();
    fireEvent.click(tab("groups"));
    expect(window.location.search).toBe("?tab=stalled");
    expect(await screen.findByTestId("coord-subprojects-strip")).toBeVisible();
    expect(screen.getByTestId("coord-subprojects-tab-stalled")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(pressed()).toEqual(["Session groups12 stalled"]);
    // The view counts them itself: one page shows one number of them.
    fetchSubprojects.mockResolvedValue({ items: [], total: 9 });
    fireEvent.click(screen.getByTestId("coord-subprojects-refresh"));
    await waitFor(() =>
      expect(tab("groups")).toHaveTextContent("Session groups9 stalled")
    );
    expect(screen.getByTestId("coord-subprojects-filter-select")).toBeDefined();
    fireEvent.click(tab("overview"));
    expect(window.location.search).toBe("");
    expect(strip()).toBeVisible();
  });

  it.each(["open", "needs_you", "done", "all"])(
    "keep the address ?tab=%s",
    async (view) => {
      window.history.replaceState(null, "", `${PAGE}?tab=${view}`);
      render(<CoordSubprojectsPage />);
      expect(
        await screen.findByTestId(`coord-subprojects-tab-${view}`)
      ).toHaveAttribute("aria-pressed", "true");
      expect(screen.queryByTestId("coord-subprojects-plans")).toBeNull();
    }
  );

  it("have no number when coord did not count them", async () => {
    fetchSubprojects.mockResolvedValue({ items: [] });
    await open();
    await waitFor(() => expect(fetchSubprojects).toHaveBeenCalled());
    await act(async () => {});
    expect(tab("groups")).toHaveTextContent(/^Session groups–$/);
  });

  it("ask for no list of plans but the one that is counted", async () => {
    window.history.replaceState(null, "", `${PAGE}?tab=all`);
    render(<CoordSubprojectsPage />);
    await waitFor(() => expect(tab("stopped")).toHaveTextContent("18"));
    expect(askedFor("view=stopped")).toBe(1);
    expect(askedFor("view=needs_operator")).toBe(0);
    expect(askedFor("status=blocked")).toBe(0);
  });

  it("read no reason of a blocked plan", async () => {
    await open();
    await waitFor(() =>
      expect(screen.getByTestId("coord-plans-blocked")).toHaveTextContent(
        "The old runner"
      )
    );
    const reads = () => askedFor("plans/stuck");
    const before = reads();
    expect(before).toBeGreaterThan(0);
    fireEvent.click(tab("stopped"));
    await refresh();
    await refresh();
    expect(reads()).toBe(before);
  });

  it("read none for a search in another list either", async () => {
    server.blocked = ["a", "b", "c", "d", "e", "f"].map((slug) => ({
      slug,
      status: "blocked",
    }));
    server.byName = ["a", "b", "c", "d", "e", "f"].map((slug) =>
      row({ slug, status: "blocked", group: null })
    );
    await open();
    await section("blocked");
    await waitFor(() => expect(askedFor("plans/a")).toBeGreaterThan(0));
    fireEvent.click(tab("stopped"));
    search("nearly");
    await screen.findByTestId("coord-plans-found");
    await act(async () => {});
    expect(askedFor("plans/f")).toBe(0);
  });
});
