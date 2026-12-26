/**
 * /admin/coord/unfinished, "Left open": the seven states of the page, and
 * "Close anyway" from the question to the runner's answer.
 *
 * Everything below the page is real except the network: `httpClient` answers
 * from `replies`, and the socket client is a mock, because its own test covers
 * every frame.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalEndAnswer } from "@/lib/api/deviceTerminalEnd";

const endTerminalSession =
  vi.fn<(device: string, session: string) => Promise<TerminalEndAnswer>>();
vi.mock("@/lib/api/deviceTerminalEnd", () => ({
  endTerminalSession: (device: string, session: string) =>
    endTerminalSession(device, session),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
// The confirm button refuses clicks that no person made, and jsdom can make no
// other. That gate has its own test.
vi.mock("@/components/ui/destructive-button", () => ({
  isSyntheticClick: () => false,
  DestructiveButton: (props: Record<string, unknown>) => (
    <button type="button" {...props} />
  ),
}));

type Reply = unknown;
const replies = {
  /** One answer for every read, or one after the other. */
  fleet: [] as Reply[],
  devices: [] as Reply,
  closed: null as Reply,
  resuming: true as boolean | null,
};
const fleetReads: string[] = [];

function reply(value: Reply): Response {
  if (value instanceof Error) {
    const body = JSON.stringify({ error: "x", message: value.message });
    return new Response(body, { status: 502 });
  }
  return new Response(JSON.stringify(value));
}
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: async (url: string) => {
      if (url.startsWith("/api/v1/operations/sessions/fleet")) {
        fleetReads.push(url);
        const next =
          replies.fleet.length > 1 ? replies.fleet.shift() : replies.fleet[0];
        return reply(next);
      }
      if (url === "/api/v1/devices") return reply(replies.devices);
      if (url === "/api/v1/operations/unfinished-sessions") {
        return reply(replies.closed);
      }
      if (url === "/api/v1/operations/tenant-policy/resume-unfinished") {
        return reply({
          resume_unfinished_enabled: replies.resuming,
          can_edit: true,
        });
      }
      throw new Error(`unexpected request ${url}`);
    },
  },
}));

import {
  alarm,
  at,
  computer,
  fleetAnswer,
  hoursAgo,
  NOW,
  session,
  sessions,
  waitingSession,
} from "./__tests__/leftOpen";
import type { Computer, LeftOpenSession } from "./_lib/leftOpenRead";
import UnfinishedSessionsPage from "./page";

const HOSTS = ["spaceship", "nawa", "nilan"];

function closedSessions(n: number) {
  return {
    state: "ok",
    reason: null,
    detail: null,
    truncated: false,
    sessions: Array.from({ length: n }, (_, index) => ({
      claude_session_id: `closed-${index}`,
      coord_session_id: `coord-${index}`,
      device_id: "id-of-nilan",
      hostname: "nilan",
      account_label: null,
      config_dir: null,
      working_dir: null,
      worktree_path: null,
      work_unit_slug: `closed plan ${index}`,
      last_acted_at: null,
      closed_at: at(9),
      liveness: "process_gone",
      liveness_basis: "census",
      transcript: null,
      last_resume_attempt_at: null,
      resume_verdict: null,
    })),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  replies.fleet = [fleetAnswer({ computers: [] })];
  replies.devices = HOSTS.map((host) => ({ id: `id-of-${host}` }));
  replies.closed = closedSessions(2);
  replies.resuming = true;
  fleetReads.length = 0;
  endTerminalSession.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Renders the page and waits until every read has ended. */
async function open(...fleet: Reply[]) {
  if (fleet.length > 0) replies.fleet = fleet;
  const page = render(<UnfinishedSessionsPage />);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  return page;
}

const strip = () => screen.getByTestId("unfinished-sentence");
/** The strip's words, headline and detail as one text. */
const sentence = () =>
  [...strip().children]
    .map((part) => part.textContent)
    .join(" ")
    .trim();
const level = () => strip().getAttribute("data-health-level");
const computers = () => screen.getAllByTestId("left-open-computer");
const lineOf = (hostname: string) => {
  const line = computers().find(
    (item) => item.getAttribute("data-device-id") === `id-of-${hostname}`
  );
  if (!line) throw new Error(`no line for ${hostname}`);
  return line;
};
const factsOf = (hostname: string) =>
  within(lineOf(hostname)).getByTestId("left-open-facts").textContent;
const sessionLine = (name: string) => {
  const line = screen.getByText(name).closest("li");
  if (!line) throw new Error(`no line for ${name}`);
  return line;
};
const paragraphs = (line: Element) =>
  [...line.querySelectorAll("p")].map((part) => part.textContent);
/** What the line of a computer explains under its facts. */
const notesOf = (hostname: string) =>
  within(lineOf(hostname)).getByTestId("left-open-notes").textContent;
/** Asks coord again, as the page does every minute. */
const readAgain = () =>
  act(async () => {
    fireEvent.click(screen.getByTestId("left-open-refresh"));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

describe("12 and 6 left open", () => {
  const spaceship = [
    session("spaceship", "typed text", ["unsent_text", "background_work"]),
    ...sessions(7, "spaceship", ["own_unsaved_work"]),
    ...sessions(4, "spaceship", ["background_work"]),
  ];
  const nawa = sessions(6, "nawa", ["repeating_schedule"]);
  const answer = () =>
    fleetAnswer({
      computers: [
        computer("spaceship", {
          leftOpen: 12,
          lastClosedAt: at(9, 0, 23),
          finishedRecently: 3,
          alarm: alarm({
            claimedAt: at(14, 27),
            claimedBy: "agent:01234567-89ab-4cde-8f01-23456789abcd",
          }),
        }),
        computer("nawa", { leftOpen: 6, lastClosedAt: at(14) }),
        computer("nilan"),
      ],
      sessions: [...nawa, ...spaceship],
    });

  it("says first what only the reader can do, then what has stopped", async () => {
    await open(answer());
    expect(sentence()).toBe(
      "1 tab on spaceship has unsent text or an open dialog. Only you can end that, in the tab. " +
        "Closing has stopped on spaceship: 12 sessions that finished more than three hours ago are still open. The hourly job has been on it since 14:27. " +
        "6 sessions that finished more than three hours ago are still open on nawa. The hourly job is not on it right now. " +
        "2 closed sessions have work left. Read 14:31."
    );
    expect(level()).toBe("red");
  });

  it("has a line for every computer, in coord's order, with its numbers", async () => {
    await open(answer());
    expect(computers()).toHaveLength(3);
    expect(factsOf("spaceship")).toBe(
      "12 left open · 3 finished less than three hours ago · last tab closed 23 Dec, 09:00"
    );
    expect(factsOf("nawa")).toBe("6 left open · last tab closed 14:00");
    expect(factsOf("nilan")).toBe("0 left open · last tab closed 14:00");
    expect(
      computers().map((item) => item.getAttribute("data-closing"))
    ).toEqual(["stopped", "piled_up", "works"]);
    expect(
      within(lineOf("nawa")).getByTestId("left-open-devops")
    ).toHaveAttribute("href", "/admin/coord/devops#memory-nawa");
  });

  it("names on the line who has taken up a pile", async () => {
    await open(answer());
    expect(notesOf("spaceship")).toContain(
      "The hourly job has been on it since 14:27. Taken up by agent 01234567."
    );
    expect(notesOf("nawa")).toContain("The hourly job is not on it right now.");
  });

  it("shows the ones that need the reader, and folds the rest into a count", async () => {
    await open(answer());
    const line = lineOf("spaceship");
    expect(within(line).getAllByTestId("left-open-session")).toHaveLength(1);
    expect(paragraphs(sessionLine("typed text"))).toEqual([
      "typed text",
      "finished 09:31 · held since 10:31 · on the page “web”",
      "There is unsent text in it. Only you can end this, in the tab.",
      "A command, an agent or a monitor is still running. It ends by itself; after three hours the hourly job asks the session about it.",
    ]);
    const fold = within(line).getByTestId("left-open-fold");
    expect(fold).toHaveTextContent(
      "11 more: 7 with work that exists only on that computer · 4 still running a command, an agent or a monitor"
    );
    expect(fold).toHaveAttribute("aria-expanded", "false");
  });

  it("has a line with a reason for every session that is counted", async () => {
    await open(answer());
    for (const fold of screen.getAllByTestId("left-open-fold")) {
      fireEvent.click(fold);
    }
    for (const [host, count] of [
      ["spaceship", 12],
      ["nawa", 6],
    ] as const) {
      const rows = within(lineOf(host)).getAllByTestId("left-open-session");
      expect(rows).toHaveLength(count);
      for (const row of rows) {
        expect(row.textContent).toMatch(
          /(hourly job|Only you can end this|ends by itself)/
        );
      }
    }
    expect(screen.queryByTestId("left-open-unlisted")).toBeNull();
  });

  it("says so when coord counts more than it lists", async () => {
    await open(
      fleetAnswer({
        computers: [computer("nawa", { leftOpen: 6 })],
        sessions: nawa.slice(0, 4),
      })
    );
    expect(screen.getByTestId("left-open-unlisted")).toHaveTextContent(
      "2 more are counted there and not listed here."
    );
  });

  it("does not take the time of a finish taken back for a finish", async () => {
    await open(
      fleetAnswer({
        computers: [computer("nawa", { leftOpen: 1 })],
        sessions: [
          session("nawa", "went on", ["finish_taken_back"], {
            finished: false,
            statusSince: at(9, 31),
          }),
        ],
      })
    );
    expect(paragraphs(sessionLine("went on"))).toEqual([
      "went on",
      "finish taken back · held since 10:31 · on the page “web”",
      "It went on working after it reported finished. The hourly job ends this.",
    ]);
  });

  it("does not call a finish that was never taken one that was taken back", async () => {
    await open(
      fleetAnswer({
        computers: [computer("nawa", { leftOpen: 1 })],
        sessions: [
          session("nawa", "refused", ["coord_not_finished"], {
            finished: false,
          }),
        ],
      })
    );
    expect(paragraphs(sessionLine("refused"))).toEqual([
      "refused",
      "not finished as coord reads it · held since 10:31 · on the page “web”",
      "Its finish was not taken. The hourly job ends this.",
    ]);
  });

  it("says when a session's status was not in the answer", async () => {
    await open(
      fleetAnswer({
        computers: [computer("nawa", { leftOpen: 1 })],
        sessions: [
          session("nawa", "no status", ["background_work"], {
            finished: undefined,
          }),
        ],
      })
    );
    expect(paragraphs(sessionLine("no status"))[1]).toMatch(
      /^whether it still reads finished is not known · /
    );
  });
});

describe("none left open", () => {
  it("says so only as far as it was read", async () => {
    await open(fleetAnswer({ computers: HOSTS.map((host) => computer(host)) }));
    expect(sentence()).toBe(
      "Finished sessions close by themselves on all 3 computers. Nothing needs you. 2 closed sessions have work left. Read 14:31."
    );
    expect(level()).toBe("green");
    expect(computers()).toHaveLength(3);
    expect(screen.queryByTestId("left-open-session")).toBeNull();
    expect(screen.queryByTestId("waiting-for-answer")).toBeNull();
  });
});

describe("a computer that is not heard from", () => {
  it("reads UNKNOWN, with its last numbers and since when", async () => {
    await open(
      fleetAnswer({
        computers: [
          computer("nawa", {
            heard: "stale",
            heardAt: at(3, 12),
            leftOpen: 4,
          }),
          computer("nilan"),
        ],
        sessions: sessions(4, "nawa", ["background_work"], {
          page: { name: "web", current: false },
        }),
      })
    );
    expect(lineOf("nawa")).toHaveTextContent("UNKNOWN");
    expect(factsOf("nawa")).toBe(
      "not heard from since 03:12 · 4 left open then · last tab closed 14:00"
    );
    expect(sentence()).toContain(
      "Closing works on nilan. nawa has not been heard from since 03:12; 4 sessions were left open there then."
    );
    expect(level()).toBe("amber");
    fireEvent.click(screen.getByTestId("left-open-fold"));
    expect(screen.getAllByTestId("left-open-session")[0]).toHaveTextContent(
      "last seen on the page “web”"
    );
  });

  it("asks nothing of the reader about tabs that may be long gone", async () => {
    await open(
      fleetAnswer({
        computers: [
          computer("nawa", { heard: "stale", heardAt: at(3, 12), leftOpen: 2 }),
        ],
        sessions: sessions(2, "nawa", ["unsent_text"]),
      })
    );
    expect(screen.queryByTestId("left-open-session")).toBeNull();
    expect(sentence()).not.toContain("unsent text");
    fireEvent.click(screen.getByTestId("left-open-fold"));
    for (const row of screen.getAllByTestId("left-open-session")) {
      expect(row).toHaveAttribute("data-attention", "none");
      expect(paragraphs(row).at(-1)).toBe(
        "There is unsent text in it. As of 03:12."
      );
    }
  });

  it("does not hide the number when coord lists none of them", async () => {
    await open(
      fleetAnswer({
        computers: [computer("nawa", { heard: "stale", leftOpen: 4 })],
      })
    );
    expect(screen.getByTestId("left-open-unlisted")).toHaveTextContent(
      "4 sessions are counted there and not listed here."
    );
  });
});

describe("closing paused", () => {
  it("says since when, why, and who lifts it", async () => {
    await open(
      fleetAnswer({
        computers: [
          computer("nawa", {
            leftOpen: 2,
            closing: "paused",
            closingSource: "false_close",
            closingSince: at(12, 5),
          }),
        ],
        sessions: sessions(2, "nawa", ["closing_paused:false_close"]),
      })
    );
    expect(sentence()).toContain(
      "Closing is paused on nawa since 12:05, because a tab was closed there with work left. The hourly job lifts the pause once it has the cause."
    );
    expect(lineOf("nawa")).toHaveTextContent("closing is paused");
    expect(notesOf("nawa")).toMatch(/^Paused since 12:05/);
    expect(level()).toBe("amber");
  });
});

describe("a runner that reports nothing", () => {
  const answer = () =>
    fleetAnswer({
      computers: [
        computer("nawa", {
          leftOpen: 2,
          closing: "not_reported",
          lastClosedAt: null,
        }),
      ],
      sessions: sessions(2, "nawa", null),
    });

  it("says that it is too old to say why, on the fold and on every line", async () => {
    await open(answer());
    expect(sentence()).toContain(
      "Restart the runner on nawa: it is too old to close tabs."
    );
    const fold = screen.getByTestId("left-open-fold");
    expect(fold).toHaveTextContent(
      "2 sessions with no reason: the runner there is too old to say why"
    );
    fireEvent.click(fold);
    for (const row of screen.getAllByTestId("left-open-session")) {
      expect(row).toHaveTextContent("The runner there is too old to say why.");
    }
  });
});

describe("a failed read", () => {
  it("is UNKNOWN and never none", async () => {
    await open(new Error("coord could not be reached"));
    expect(sentence()).toContain(
      "Which finished sessions are still open is UNKNOWN: the read failed. 2 closed sessions have work left."
    );
    expect(level()).toBe("amber");
    expect(screen.getByTestId("left-open-failed").textContent).toBe(
      "UNKNOWN, not none. The read failed: coord could not be reached"
    );
    expect(screen.queryByTestId("left-open-computer")).toBeNull();
    expect(screen.getAllByTestId("unfinished-row")).toHaveLength(2);
  });

  it("keeps what was read before, says so, and is not green", async () => {
    await open(
      fleetAnswer({ computers: [computer("nilan")] }),
      new Error("down")
    );
    expect(level()).toBe("green");
    await readAgain();
    expect(sentence()).toMatch(
      /^Coord could not be read again; this is what it said at 14:31\./
    );
    expect(sentence()).not.toContain("Nothing needs you");
    expect(level()).toBe("amber");
    expect(screen.getByTestId("left-open-stale").textContent).toBe(
      "Reading it again failed: down"
    );
    expect(computers()).toHaveLength(1);
  });
});

describe("a coord that is too old to tell", () => {
  it("shows no session and offers no close, whatever it listed", async () => {
    const { computers: _, ...tooOld } = fleetAnswer({
      computers: [],
      sessions: [
        session("nawa", "a working session", null),
        session("nawa", "another one", ["unsent_text"]),
      ],
    });
    const { container } = await open(tooOld);
    expect(sentence()).toMatch(
      /^Coord is too old to tell which finished sessions are still open\./
    );
    expect(level()).toBe("amber");
    expect(screen.getByTestId("left-open-too-old")).toHaveTextContent(
      "UNKNOWN, not none."
    );
    expect(container).not.toHaveTextContent("a working session");
    expect(screen.queryByTestId("left-open-session")).toBeNull();
    expect(screen.queryByTestId("left-open-close")).toBeNull();
    expect(screen.queryByTestId("left-open-computer")).toBeNull();
  });
});

describe("what holds a tab", () => {
  it("shows a word this page does not know as it is", async () => {
    await open(
      fleetAnswer({
        computers: [computer("nawa", { leftOpen: 1 })],
        sessions: [session("nawa", "odd", ["solar_flare"])],
      })
    );
    expect(sessionLine("odd")).toHaveTextContent("Held by “solar_flare”.");
    expect(sentence()).toContain("What holds 1 open tab is not known");
  });
});

describe("sessions that wait for the reader's answer", () => {
  it("stand under their own heading after a day, and are never left open", async () => {
    await open(
      fleetAnswer({
        computers: [
          computer("nawa", {
            waitingForAnswer: [
              waitingSession("asked long ago", hoursAgo(30)),
              waitingSession("asked just now", hoursAgo(1)),
            ],
          }),
        ],
      })
    );
    expect(factsOf("nawa")).toBe(
      "0 left open · 2 wait for your answer · last tab closed 14:00"
    );
    expect(sentence()).toMatch(/^2 sessions wait for your answer\./);
    expect(screen.getByTestId("waiting-for-answer")).toHaveTextContent(
      "Not counted as left open. The hourly job is taking these over; an answer from you still helps."
    );
    const waiting = screen.getAllByTestId("waiting-session");
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toHaveTextContent(
      "asked long agoon nawa · waiting since 23 Dec, 08:31"
    );
    expect(
      screen.getByRole("link", { name: "Answer “asked long ago”" })
    ).toHaveAttribute(
      "href",
      "/admin/coord/questions/question-of-asked%20long%20ago"
    );
  });
});

describe("the last thirty days", () => {
  it.each([
    [
      { closed: 1412, lookedAt: 1409, workLeft: 0 },
      "1,412 tabs closed by themselves in the last 30 days. 1,409 of them have been checked since. None had work left.",
    ],
    [
      { closed: 2, lookedAt: 1, workLeft: 1 },
      "2 tabs closed by themselves in the last 30 days. 1 of them has been checked since. 1 had work left.",
    ],
    // The first look finds it, long before the second one.
    [
      { closed: 1, lookedAt: 0, workLeft: 1 },
      "1 tab closed by itself in the last 30 days. 1 had work left.",
    ],
    [
      { closed: 3, lookedAt: 0, workLeft: 0 },
      "3 tabs closed by themselves in the last 30 days. Whether any had work left is checked within a day.",
    ],
    [
      { closed: 0, lookedAt: 0, workLeft: 0 },
      "No tab closed by itself in the last 30 days.",
    ],
    [
      null,
      "How many tabs closed by themselves in the last 30 days could not be read.",
    ],
  ])("%j", async (last30Days, text) => {
    await open(fleetAnswer({ computers: [computer("nawa")], last30Days }));
    expect(screen.getByTestId("last-30-days").textContent).toBe(text);
  });
});

describe("what is not counted", () => {
  const others = async (
    n: number | null | undefined,
    over?: Partial<Computer>
  ) => {
    await open(
      fleetAnswer({
        computers: [computer("nawa", { otherOrganisations: n, ...over })],
      })
    );
    return screen.getByTestId("not-counted").textContent;
  };

  it("names the sessions of another organisation as a number", async () => {
    expect(await others(2)).toContain(
      "2 sessions that another organisation left open on these computers."
    );
  });

  it("does not name those that a computer's line counts already", async () => {
    expect(await others(6)).not.toContain("another organisation");
    expect(screen.getByTestId("left-open-facts")).toHaveTextContent(
      "0 left open · 6 more in another organisation"
    );
  });

  it("does not pass off what a silent computer had as what is open now", async () => {
    expect(await others(2, { heard: "stale" })).not.toContain(
      "another organisation"
    );
  });

  it.each([null, undefined])(
    "says when coord does not say that number: %s",
    async (n) => {
      expect(await others(n)).toContain(
        "Coord does not say how many another organisation left open on nawa."
      );
    }
  );

  it("names what else is left out", async () => {
    const text = await others(0);
    expect(text).toContain("sessions that stopped without reporting finished");
    expect(text).toContain("that their user keeps open (“Hands off”)");
  });
});

describe("Close anyway", () => {
  const tab = session("nawa", "the tab", [
    "background_work",
    "unsent_text",
    "wake_up_pending",
    "own_unsaved_work",
  ]);
  const answer = (
    row: LeftOpenSession | null = tab,
    over: Partial<Computer> = {}
  ) =>
    fleetAnswer({
      computers: [computer("nawa", { leftOpen: 1, ...over })],
      sessions: row ? [row] : [],
    });
  const ask = () => {
    const button = screen.getByTestId("left-open-close");
    button.focus();
    fireEvent.click(button);
    return button;
  };
  const confirm = () =>
    act(async () => {
      fireEvent.click(screen.getByTestId("close-anyway-confirm"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  const outcome = () => screen.getByTestId("left-open-outcome");

  it("names everything that ends with the tab, and what stays", async () => {
    await open(answer());
    ask();
    const dialog = screen.getByRole("alertdialog", {
      name: "Close “the tab” on nawa?",
    });
    expect(dialog).toHaveTextContent(
      "Its files, its branches and its conversation stay."
    );
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent)
    ).toEqual([
      "The command, agent or monitor that is still running in it.",
      "The unsent text.",
      "The wake-up it has set itself.",
    ]);
  });

  it.each([
    ["does not say", null, "Not known: the runner there does not say"],
    ["knows of nothing", ["own_unsaved_work"], "Nothing that its runner has"],
  ])(
    "does not promise too much when the runner %s",
    async (_why, held, text) => {
      await open(answer(session("nawa", "the tab", held)));
      ask();
      expect(screen.getByTestId("close-anyway-blast-radius")).toHaveTextContent(
        text
      );
    }
  );

  it("sends nothing when the reader thinks better of it", async () => {
    await open(answer());
    const button = ask();
    await act(async () => {
      fireEvent.click(screen.getByTestId("close-anyway-cancel"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(endTerminalSession).not.toHaveBeenCalled();
    expect(button).toHaveFocus();
  });

  it("looks again, sends the order, and says closing and then closed", async () => {
    let settle: (value: TerminalEndAnswer) => void = () => {};
    endTerminalSession.mockReturnValue(
      new Promise((resolve) => {
        settle = resolve;
      })
    );
    await open(answer(), answer(), answer(null, { leftOpen: 0 }));
    expect(fleetReads).toHaveLength(1);
    ask();
    await confirm();
    expect(fleetReads).toHaveLength(2);
    expect(endTerminalSession.mock.calls).toEqual([
      ["id-of-nawa", "nawa/the tab"],
    ]);
    const button = screen.getByTestId("left-open-close");
    expect(button).toHaveTextContent("Closing…");
    expect(button).toHaveAccessibleName("Closing… (“the tab”)");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await act(async () => {
      settle({ kind: "ended" });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(outcome()).toHaveTextContent("Closed 14:31.");
    expect(outcome()).toHaveFocus();
    expect(screen.getByTestId("left-open-announce")).toHaveTextContent(
      "the tab: Closed 14:31."
    );
    // Coord no longer lists it; the line stays to say what became of it.
    expect(fleetReads).toHaveLength(3);
    expect(factsOf("nawa")).toContain("0 left open");
    expect(sessionLine("the tab")).toBeInTheDocument();
    expect(screen.queryByTestId("left-open-close")).toBeNull();
  });

  it("keeps every line and the focus in place inside an open fold", async () => {
    const rows = sessions(3, "nawa", ["own_unsaved_work"]);
    const listed = (left: LeftOpenSession[]) =>
      fleetAnswer({
        computers: [computer("nawa", { leftOpen: left.length })],
        sessions: left,
      });
    const names = () =>
      screen
        .getAllByTestId("left-open-session")
        .map((line) => line.querySelector("p")?.textContent);
    let settle: (value: TerminalEndAnswer) => void = () => {};
    endTerminalSession.mockReturnValue(
      new Promise((resolve) => {
        settle = resolve;
      })
    );
    await open(
      listed(rows),
      listed(rows),
      listed(rows.filter(({ name }) => name !== "own_unsaved_work 2"))
    );
    const fold = screen.getByTestId("left-open-fold");
    fireEvent.click(fold);
    const inOrder = names();
    expect(inOrder).toHaveLength(3);

    const button = within(sessionLine("own_unsaved_work 2")).getByRole(
      "button"
    );
    button.focus();
    fireEvent.click(button);
    await confirm();
    expect(button).toHaveTextContent("Closing…");
    expect(button).toHaveFocus();
    expect(names()).toEqual(inOrder);

    await act(async () => {
      settle({ kind: "ended" });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(names()).toEqual(inOrder);
    expect(outcome()).toHaveFocus();
    expect(fold).toHaveTextContent(
      "3 sessions: 2 with work that exists only on that computer · 1 no longer left open"
    );
    // With the fold closed, what became of the order is still in view.
    fireEvent.click(fold);
    expect(names()).toEqual(["own_unsaved_work 2"]);
  });

  it("says why it was not closed, and offers it again", async () => {
    endTerminalSession.mockResolvedValue({
      kind: "refused",
      code: "operator_stamp_required",
      message: null,
    });
    await open(answer());
    ask();
    await confirm();
    expect(outcome()).toHaveTextContent(
      "Not closed: the runner on nawa did not take this for its owner's order. Close the tab on nawa, on the runner page “web”."
    );
    expect(screen.getByTestId("left-open-close")).toHaveTextContent(
      "Close anyway"
    );
    expect(screen.getByTestId("left-open-close")).toHaveAccessibleName(
      "Close anyway (“the tab”)"
    );
  });

  it.each([
    [
      "it has left the list",
      answer(null, { leftOpen: 0 }),
      /^No longer left open: .* Nothing was sent\.$/,
    ],
    [
      "it finished once more",
      answer({ ...tab, statusSince: hoursAgo(3.2) }),
      /^Not closed: it has worked again since then\./,
    ],
    [
      "it took its finish back",
      answer({ ...tab, finished: false }),
      /^Not closed: it has worked again since then\./,
    ],
    [
      "the second read fails",
      new Error("down"),
      /^Not closed: .* could not be checked\./,
    ],
  ])(
    "sends nothing when %s meanwhile, and says why on the line",
    async (_why, second, text) => {
      await open(answer(), second);
      ask();
      await confirm();
      expect(endTerminalSession).not.toHaveBeenCalled();
      expect(outcome().textContent).toMatch(text);
    }
  );

  it("sends nothing when coord is too old by then, which leaves no line", async () => {
    await open(answer(), { sessions: [], nextCursor: null });
    ask();
    await confirm();
    expect(endTerminalSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId("left-open-outcome")).toBeNull();
    expect(screen.getByTestId("left-open-announce").textContent).toMatch(
      /Not closed/
    );
  });

  describe("while the page reads coord again behind the dialog", () => {
    const quiet = session("nawa", "the tab", ["background_work"]);
    const askThenRead = async (after: LeftOpenSession) => {
      endTerminalSession.mockResolvedValue({ kind: "ended" });
      await open(answer(quiet), answer(after));
      ask();
      const asked = screen.getByRole("alertdialog").textContent;
      await readAgain();
      expect(screen.getByRole("alertdialog").textContent).toBe(asked);
      await confirm();
    };

    it("sends nothing when the session went back to work", async () => {
      await askThenRead({
        ...quiet,
        finished: false,
        statusSince: hoursAgo(0.1),
      });
      expect(endTerminalSession).not.toHaveBeenCalled();
      expect(outcome()).toHaveTextContent(
        "Not closed: it has worked again since then."
      );
    });

    it("sends nothing when somebody typed into the tab", async () => {
      const held = {
        reasons: ["background_work", "unsent_text"],
        since: at(9),
      };
      await askThenRead({ ...quiet, held });
      expect(endTerminalSession).not.toHaveBeenCalled();
      expect(outcome()).toHaveTextContent(
        "Not closed: something new is in the tab. There is unsent text in it."
      );
    });

    it("sends the order when nothing has changed", async () => {
      await askThenRead(quiet);
      expect(endTerminalSession).toHaveBeenCalledTimes(1);
    });
  });

  it("reads closing until the answer, whatever coord says meanwhile", async () => {
    endTerminalSession.mockReturnValue(new Promise(() => {}));
    await open(
      answer(),
      answer(),
      answer({ ...tab, statusSince: hoursAgo(0.1) })
    );
    ask();
    await confirm();
    await readAgain();
    expect(screen.getByTestId("left-open-close")).toHaveTextContent("Closing…");
  });

  it("asks nothing more about a tab that was closed from here", async () => {
    endTerminalSession.mockResolvedValue({ kind: "ended" });
    await open(answer());
    expect(sentence()).toMatch(/^1 tab on nawa has unsent text/);
    ask();
    await confirm();
    // Coord still lists it.
    expect(factsOf("nawa")).toContain("1 left open");
    expect(outcome()).toHaveTextContent("Closed 14:31.");
    expect(sentence()).not.toContain("unsent text");
    expect(level()).not.toBe("red");
  });

  it("brings the next one that needs the reader into view", async () => {
    endTerminalSession.mockResolvedValue({ kind: "ended" });
    await open(
      fleetAnswer({
        computers: [computer("nawa", { leftOpen: 6 })],
        sessions: sessions(6, "nawa", ["unsent_text"]),
      })
    );
    const buttons = () => screen.getAllByTestId("left-open-close");
    expect(buttons()).toHaveLength(3);
    fireEvent.click(buttons()[0] as HTMLElement);
    await confirm();
    expect(buttons()).toHaveLength(3);
    expect(screen.getAllByTestId("left-open-session")).toHaveLength(4);
  });

  const unclear: [TerminalEndAnswer, string][] = [
    [
      {
        kind: "still_open",
        message: "the tab is gone, and its Claude Code still runs ([4711])",
      },
      "Not ended. The runner on nawa says: the tab is gone, and its Claude Code still runs ([4711]).",
    ],
    [
      { kind: "unknown", message: null },
      "No answer from nawa, so it may or may not have closed.",
    ],
  ];
  it.each(unclear)(
    "keeps the line of %j when coord no longer lists the session",
    async (said, text) => {
      endTerminalSession.mockResolvedValue(said);
      await open(answer(), answer(), answer(null, { leftOpen: 0 }));
      ask();
      await confirm();
      expect(factsOf("nawa")).toContain("0 left open");
      expect(outcome()).toHaveTextContent(text);
      expect(outcome()).toHaveFocus();
      expect(screen.queryByTestId("left-open-close")).toBeNull();
    }
  );

  it.each(unclear)(
    "offers it again after %j while coord still lists the session",
    async (said, text) => {
      endTerminalSession.mockResolvedValue(said);
      await open(answer());
      ask();
      await confirm();
      expect(outcome()).toHaveTextContent(text);
      expect(screen.getByTestId("left-open-close")).toHaveTextContent(
        "Close anyway"
      );
    }
  );

  it("is only for the computer's owner", async () => {
    replies.devices = [{ id: "id-of-nilan" }];
    await open(answer());
    expect(screen.queryByTestId("left-open-close")).toBeNull();
    expect(lineOf("nawa")).toHaveTextContent(
      "Only its owner can close tabs there."
    );
    expect(sessionLine("the tab")).toHaveTextContent(
      "Only somebody at that computer can end this, in the tab."
    );
    expect(lineOf("nawa")).not.toHaveTextContent(/\byou\b/i);
    // What only its owner can end is no task for this reader.
    expect(level()).not.toBe("red");
  });

  it("is not offered while it could not be read whose computer it is", async () => {
    replies.devices = new Error("down");
    await open(answer());
    expect(screen.queryByTestId("left-open-close")).toBeNull();
    expect(lineOf("nawa")).toHaveTextContent(
      "Whether this computer is yours could not be read, so its tabs cannot be closed from here."
    );
    expect(sentence()).toContain(
      "Which of these computers are yours could not be read."
    );
  });
});

describe("headings", () => {
  it("go down by one level at a time", async () => {
    await open(
      fleetAnswer({
        computers: [
          computer("nawa", {
            waitingForAnswer: [waitingSession("asked", hoursAgo(30))],
          }),
        ],
      })
    );
    expect(
      screen
        .getAllByRole("heading")
        .map((heading) => [heading.tagName, heading.textContent])
    ).toEqual([
      ["H2", "Left open"],
      ["H3", "nawa"],
      ["H2", "Waiting for your answer for more than a day"],
      ["H2", "Closed, work left"],
      ["H2", "Resume unfinished sessions automatically"],
    ]);
  });
});
