/**
 * GitHub's routing labels in the Roles panel (plan
 * `2027-01-02-fleet-roles-panel-says-routing-labels-follow-the-role`): what
 * the confirm step says before a role is saved, what the note says of coord's
 * `github_routing_labels` after it, and what a row says while a role takes no
 * CI. The words themselves are tested in `roleRoutingLabels.test.ts`; this
 * file tests that the panel shows the right ones for the machine at hand.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { FixedPresentationMode } from "@/components/presentation";
import {
  BOX,
  ORG,
  REPO,
  ciHost,
  linksBody,
  rolesBody,
  workstation,
} from "@/test/fleetRolesFixture";

const fetchMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: (...args: unknown[]) => fetchMock(...args) },
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: true }),
}));

import { FleetRolesSection } from "./FleetRolesSection";
import { DISPATCH_ROLES, ROLE_OPENS } from "./fleetDispatchRoles";
import { parseMachines, type MachinesRead } from "./maintenanceWindow";

// By what a role does, not by its name: a rename must not touch these tests.
const CLOSES_CI = DISPATCH_ROLES.find((r) => !ROLE_OPENS[r].ci)!;
const TAKES_CI = DISPATCH_ROLES.find((r) => ROLE_OPENS[r].ci)!;
const TAKES_ONLY_CI = DISPATCH_ROLES.find(
  (r) => ROLE_OPENS[r].ci && !ROLE_OPENS[r].agent
)!;

const json = (body: unknown) => ({
  ok: true,
  status: 200,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

/** What coord answers when a change closed or opened CI. */
const SCHEDULED = {
  state: "reconcile_scheduled",
  detail: "coord holds the routing labels off a CI-closed machine (plan §D7)",
};
const LINKED_FANOUT = {
  effect: "linked_ci_host_fanout",
  plan_phase: 3,
  detail: "z",
};

let served: object[];
let answer: Record<string, unknown>;

beforeEach(() => {
  vi.mocked(toast.warning).mockClear();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.dismiss).mockClear();
  answer = { changed: true };
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
    json(init?.method === "PUT" ? answer : rolesBody(...served))
  );
});

/** Render the panel over these machines and open the first one's row. */
async function open(machines: { name: string }[], linked?: string[]) {
  served = machines;
  render(
    <FleetRolesSection
      machines={linked && parseMachines(linksBody(...linked))}
    />
  );
  fireEvent.click(await screen.findByText(machines[0]!.name));
}

async function pick(
  machines: { name: string }[],
  role: string,
  linked?: string[]
) {
  await open(machines, linked);
  fireEvent.click(screen.getByTestId(`fleet-roles-set-${role}`));
}

async function save() {
  fireEvent.change(screen.getByTestId("fleet-roles-reason"), {
    target: { value: "rebuild" },
  });
  fireEvent.click(screen.getByTestId("fleet-roles-submit"));
  await waitFor(() => expect(toast.success).toHaveBeenCalled());
  return vi.mocked(toast.warning).mock.calls.map(([m]) => String(m));
}

const followUp = () => screen.getByTestId("fleet-roles-not-yet-applied");

const effect = () => screen.getByTestId("fleet-roles-effect");

const REPO_HOST = ciHost("repo-host", [REPO]);
const ORG_HOST = ciHost("org-host", [ORG]);
const BOTH = ["repo-host", "org-host"];

describe("before saving", () => {
  it("a workstation that stops taking CI: what coord does for its linked hosts, and what it cannot", async () => {
    await pick([workstation(TAKES_CI), REPO_HOST, ORG_HOST], CLOSES_CI, BOTH);
    expect(followUp()).toHaveTextContent(
      "GitHub can still send CI jobs to 1 of the 2 CI hosts linked to this machine"
    );
    expect(followUp()).toHaveTextContent(
      "Coord takes off the GitHub labels that bring CI jobs to 1 of the 2 CI hosts linked to this machine"
    );
    expect(followUp()).toHaveTextContent("CI-node switch is turned off");
    const note = screen.getByTestId("fleet-roles-linked-hosts-note");
    expect(note).toHaveTextContent("goes on showing its own CI state");
    expect(note).toHaveTextContent("give each of its CI hosts this role too");
    const dialog = screen.getByTestId("fleet-roles-dialog");
    expect(dialog).not.toHaveTextContent("Not automatic yet");
    expect(dialog).not.toHaveTextContent("do not follow the role");
  });

  it("links that the page does not know are not read as none", async () => {
    await pick([workstation(TAKES_CI), REPO_HOST], CLOSES_CI);
    expect(followUp()).toHaveTextContent(
      "CI jobs to any CI host linked to this machine"
    );
  });

  it("a role that takes CI again puts the labels back", async () => {
    await pick([workstation(CLOSES_CI), REPO_HOST], TAKES_CI, ["repo-host"]);
    expect(followUp()).toHaveTextContent("Coord puts back the GitHub labels");
  });

  it("a CI host opened under a machine that takes no CI is not promised its labels", async () => {
    await pick(
      [ciHost("repo-host", [REPO], CLOSES_CI), workstation(CLOSES_CI)],
      TAKES_ONLY_CI,
      ["repo-host"]
    );
    expect(followUp()).toHaveTextContent(
      "The role of box-1, which this host is linked to, still takes no CI."
    );
    expect(followUp()).not.toHaveTextContent("puts back");
    expect(effect()).toHaveTextContent("That is only coord's own planning.");
  });

  it("no other confirm step speaks of coord's own planning beside the change", async () => {
    const hosts = [REPO_HOST, workstation(CLOSES_CI)];
    await pick(hosts, TAKES_ONLY_CI);
    expect(effect()).not.toHaveTextContent("planning");
    cleanup();
    await pick(hosts, CLOSES_CI, ["repo-host"]);
    expect(effect()).not.toHaveTextContent("planning");
  });

  it("a role coord has and this page does not know still shows what may follow, and is not said to take CI now", async () => {
    await pick([workstation("night_shift"), REPO_HOST], TAKES_CI);
    expect(effect()).toHaveTextContent("CI open (current state unknown).");
    expect(followUp()).toHaveTextContent("Coord puts back the GitHub labels");
  });

  it("a CI host of the whole organization is not promised what coord cannot do", async () => {
    await pick([ORG_HOST], CLOSES_CI);
    expect(followUp()).toHaveTextContent(
      "GitHub can still send CI jobs to this host"
    );
    expect(followUp()).not.toHaveTextContent("takes off");
  });

  /** Give a role by host name, for a host that coord does not list. */
  async function assign(list: object, role = CLOSES_CI, linked?: string[]) {
    fetchMock.mockImplementation(async () => json(list));
    render(
      <FleetRolesSection
        machines={linked && parseMachines(linksBody(...linked))}
      />
    );
    await screen.findByText("repo-host");
    fireEvent.change(screen.getByTestId("fleet-roles-host-input"), {
      target: { value: "new-host" },
    });
    fireEvent.click(screen.getByTestId(`fleet-roles-host-role-${role}`));
    fireEvent.click(screen.getByTestId("fleet-roles-host-open"));
  }

  it("a name coord does not list is told what happens once a runner registers", async () => {
    await assign(rolesBody(REPO_HOST));
    expect(followUp()).toHaveTextContent(
      "Coord knows no GitHub runner for this host. If one registers"
    );
  });

  it("such a name that is linked to a machine that takes no CI: which role keeps CI away", async () => {
    const list = rolesBody(REPO_HOST, workstation(CLOSES_CI));
    await assign(list, TAKES_ONLY_CI, ["new-host"]);
    expect(followUp()).toHaveTextContent(
      "The role of box-1, which this host is linked to, still takes no CI."
    );
  });

  it("a name that is missing from a list coord cut is not said to have no runner", async () => {
    await assign({ ...rolesBody(REPO_HOST), roster_truncated: true });
    expect(followUp()).toHaveTextContent(
      "Coord takes off the GitHub labels that bring CI jobs to this host"
    );
    expect(followUp()).not.toHaveTextContent("knows no GitHub runner");
  });
});

describe("after saving", () => {
  it("coord's answer and what it does not do stand in one note, the labels first", async () => {
    answer = {
      changed: true,
      effects_not_applied: [LINKED_FANOUT],
      github_routing_labels: SCHEDULED,
    };
    await pick([workstation(TAKES_CI), REPO_HOST], CLOSES_CI, ["repo-host"]);
    const notes = await save();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(
      /^Coord will now take off .* the CI host linked to box-1\./
    );
    expect(notes[0]).toContain("linked CI hosts");
    // Coord's own words for either would only say it a second time.
    expect(notes[0]).not.toMatch(/§D7|\(coord:/);
  });

  it("'scheduled' for a runner coord cannot change still says that jobs can come", async () => {
    answer = {
      changed: true,
      effects_not_applied: [],
      github_routing_labels: SCHEDULED,
    };
    await pick([ORG_HOST], CLOSES_CI);
    const notes = await save();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^GitHub can still send CI jobs to org-host/);
    expect(notes[0]).not.toContain("will now");
  });

  it("null is coord saying that no label moves, so the page says nothing, whatever it expected", async () => {
    answer = {
      changed: true,
      // Coord lists this one for any change of a workstation. It is about CI.
      effects_not_applied: [LINKED_FANOUT],
      github_routing_labels: null,
    };
    await pick([workstation(CLOSES_CI), REPO_HOST], TAKES_ONLY_CI);
    expect(followUp()).toHaveTextContent("puts back");
    expect(await save()).toEqual([]);
  });

  it("without a linked CI host, the note does not tell anybody to set theirs, but keeps the rest of coord's list", async () => {
    answer = {
      changed: true,
      effects_not_applied: [
        LINKED_FANOUT,
        { effect: "something_new", plan_phase: 9, detail: "coord words" },
      ],
      github_routing_labels: SCHEDULED,
    };
    await pick([workstation(TAKES_CI), REPO_HOST], CLOSES_CI, []);
    expect(await save()).toEqual([
      "No CI host is linked to box-1, so no GitHub labels change. Not applied by coord yet: something_new [plan phase 9] (coord: coord words).",
    ]);
  });

  it("a CI host that only its machine keeps closed: which role has to change too, before and after", async () => {
    answer = {
      changed: true,
      effects_not_applied: [],
      github_routing_labels: null,
    };
    await pick([REPO_HOST, workstation(CLOSES_CI)], TAKES_ONLY_CI, [
      "repo-host",
    ]);
    expect(followUp()).toHaveTextContent(
      "The role of box-1, which this host is linked to, still takes no CI."
    );
    expect(await save()).toEqual([
      "The role of box-1, which repo-host is linked to, still takes no CI. Change it too if repo-host should take CI again.",
    ]);
  });

  it.each([
    ["CI closes", TAKES_CI, CLOSES_CI],
    ["the page does not know the role before", "night_shift", TAKES_CI],
  ])(
    "an answer without the field is said, never read as 'nothing happens': %s",
    async (_why, from, to) => {
      answer = { changed: true, effects_not_applied: [] };
      await pick([workstation(from), REPO_HOST], to);
      const notes = await save();
      expect(notes).toHaveLength(1);
      expect(notes[0]).toContain("Coord did not say what happens");
    }
  );

  it("an older coord that lists the labels as not changed is not answered twice", async () => {
    answer = {
      changed: true,
      effects_not_applied: [
        { effect: "github_routing_labels", plan_phase: 4, detail: "x" },
      ],
    };
    await pick([workstation(TAKES_CI), REPO_HOST], CLOSES_CI);
    const notes = await save();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("GitHub routing labels were not changed");
    expect(notes[0]).not.toContain("Coord did not say");
  });

  it("a save that changed nothing says nothing about labels", async () => {
    answer = { changed: false, effects_not_applied: [] };
    await pick([workstation(TAKES_CI), REPO_HOST], CLOSES_CI);
    expect(await save()).toEqual([]);
  });

  it.each([
    ["for another role", `fleet-roles-set-${TAKES_ONLY_CI}`],
    ["to remove the machine", "fleet-roles-remove-open"],
  ])(
    "the notes that stay open go when the panel opens a dialog %s, and no other note of the page",
    async (_what, button) => {
      answer = {
        changed: true,
        effects_not_applied: [],
        github_routing_labels: SCHEDULED,
        ci_node_republish: { status: "failed", reason: "r", detail: "d" },
      };
      await pick([workstation(TAKES_CI), REPO_HOST], CLOSES_CI, ["repo-host"]);
      expect(await save()).toHaveLength(2);
      await waitFor(() =>
        expect(screen.queryByTestId("fleet-roles-dialog")).toBeNull()
      );
      const ids = vi.mocked(toast.warning).mock.calls.map(([, options]) => {
        expect(options).toMatchObject({
          duration: Infinity,
          closeButton: true,
        });
        return options!.id;
      });
      expect(new Set(ids).size).toBe(2);
      // Once, for the first dialog: saving closes none of its own notes.
      expect(toast.dismiss).toHaveBeenCalledTimes(1);
      vi.mocked(toast.dismiss).mockClear();
      fireEvent.click(screen.getByTestId(button));
      expect(vi.mocked(toast.dismiss).mock.calls).toEqual(
        ids.map((id) => [id])
      );
    }
  );

  it("after a return to the page the next dialog closes the labels' note, and the switch's stays: no row has its words", async () => {
    answer = {
      changed: true,
      effects_not_applied: [],
      github_routing_labels: SCHEDULED,
      ci_node_republish: { status: "failed", reason: "r", detail: "d" },
    };
    await pick([workstation(TAKES_CI), REPO_HOST], CLOSES_CI, ["repo-host"]);
    expect(await save()).toHaveLength(2);
    const [labels] = vi.mocked(toast.warning).mock.calls;
    cleanup();
    vi.mocked(toast.dismiss).mockClear();
    await pick([workstation(CLOSES_CI), REPO_HOST], TAKES_CI, ["repo-host"]);
    expect(vi.mocked(toast.dismiss).mock.calls).toEqual([[labels![1]!.id]]);
  });

  it("after a return to the page the switch's note goes when that machine's switch was sent, not for another machine", async () => {
    const other = {
      ...workstation(TAKES_CI),
      name: "box-2",
      device_id: "00000000-0000-4000-8000-000000000002",
      machine_key: "00000000-0000-4000-8000-000000000002/",
    };
    const failed = { status: "failed", reason: "r", detail: "d" };
    answer = { changed: true, ci_node_republish: failed };
    await pick([workstation(TAKES_CI), other], CLOSES_CI);
    const ofSwitch = () =>
      vi
        .mocked(toast.warning)
        .mock.calls.filter(([m]) =>
          String(m).includes("switch was not re-sent")
        );
    await save();
    expect(ofSwitch()[0]![0]).toMatch(/^box-1: The runner's CI-node switch/);
    const first = ofSwitch()[0]![1]!.id;
    const change = async (sent: object) => {
      cleanup();
      vi.mocked(toast.success).mockClear();
      answer = { changed: true, ci_node_republish: sent };
    };
    await change(failed);
    await pick([other, workstation(CLOSES_CI)], CLOSES_CI);
    await save();
    expect(ofSwitch()[1]![0]).toMatch(/^box-2: /);
    expect(ofSwitch()[1]![1]!.id).not.toBe(first);
    expect(toast.dismiss).not.toHaveBeenCalledWith(first);
    await change({ status: "published" });
    await pick([workstation(CLOSES_CI), other], TAKES_CI);
    expect(toast.dismiss).not.toHaveBeenCalledWith(first);
    await save();
    expect(toast.dismiss).toHaveBeenCalledWith(first);
  });

  it("the row keeps what was said of the switch, until the next save there and never before an audience", async () => {
    answer = {
      changed: true,
      ci_node_republish: { status: "failed", reason: "r", detail: "d" },
    };
    served = [workstation(TAKES_CI), REPO_HOST];
    const page = (presenting: boolean) => (
      <FixedPresentationMode presenting={presenting}>
        <FleetRolesSection />
      </FixedPresentationMode>
    );
    const kept = () => screen.queryByTestId("fleet-roles-switch-note");
    const { rerender } = render(page(false));
    fireEvent.click(await screen.findByText(BOX.name));
    expect(kept()).toBeNull();
    fireEvent.click(screen.getByTestId(`fleet-roles-set-${CLOSES_CI}`));
    served = [workstation(CLOSES_CI), REPO_HOST];
    await save();
    await screen.findByTestId("fleet-roles-linked-hosts-labels");
    // The next dialog, cancelled: its opening closed the note.
    fireEvent.click(screen.getByTestId(`fleet-roles-set-${TAKES_ONLY_CI}`));
    fireEvent.click(screen.getByTestId("fleet-roles-cancel"));
    expect(kept()).toHaveTextContent(
      "When its role was last saved here: The runner's CI-node switch was not re-sent (r: d)."
    );
    rerender(page(true));
    // The mode changes the rows' keys, so the open one has closed: open it.
    fireEvent.click(
      screen.getAllByTestId("fleet-roles-row")[0]!.querySelector("button")!
    );
    expect(
      screen.getByTestId("fleet-roles-linked-hosts-labels")
    ).toBeInTheDocument();
    expect(kept()).toBeNull();
    rerender(page(false));
    // One row is open at a time; the other one has nothing to say.
    fireEvent.click(screen.getByText("repo-host"));
    expect(kept()).toBeNull();
    fireEvent.click(screen.getByText(BOX.name));
    expect(kept()).not.toBeNull();
    answer = { changed: true, ci_node_republish: { status: "published" } };
    fireEvent.click(screen.getByTestId(`fleet-roles-set-${TAKES_ONLY_CI}`));
    await save();
    await waitFor(() => expect(kept()).toBeNull());
  });

  it("an answer that arrives once the presentation has started is not put before the audience", async () => {
    served = [workstation(TAKES_CI), REPO_HOST];
    let arrive = (_answer: object) => {};
    fetchMock.mockImplementation((_url: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Promise((resolve) => (arrive = resolve))
        : Promise.resolve(json(rolesBody(...served)))
    );
    const page = (presenting: boolean) => (
      <FixedPresentationMode presenting={presenting}>
        <FleetRolesSection />
      </FixedPresentationMode>
    );
    const { rerender } = render(page(false));
    fireEvent.click(await screen.findByText(BOX.name));
    fireEvent.click(screen.getByTestId(`fleet-roles-set-${CLOSES_CI}`));
    fireEvent.change(screen.getByTestId("fleet-roles-reason"), {
      target: { value: "rebuild" },
    });
    fireEvent.click(screen.getByTestId("fleet-roles-submit"));
    rerender(page(true));
    const reads = fetchMock.mock.calls.length;
    arrive(
      json({
        changed: true,
        effects_not_applied: [LINKED_FANOUT],
        github_routing_labels: SCHEDULED,
        ci_node_republish: { status: "failed", reason: "r", detail: "d" },
      })
    );
    // The list is read again after the notes would have been shown.
    await waitFor(() => expect(fetchMock.mock.calls.length).toBe(reads + 1));
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

describe("the row", () => {
  const ofHost = () =>
    screen.queryByTestId("fleet-roles-github-runner-warning");
  const ofBox = () => screen.queryByTestId("fleet-roles-linked-hosts-labels");
  const badges = () =>
    screen.queryAllByTestId("fleet-roles-linked-machine-closed");

  it("of a CI host whose role takes no CI says what coord does with its labels", async () => {
    await open([ciHost("repo-host", [REPO], CLOSES_CI)]);
    expect(ofHost()).toHaveTextContent(
      "While this role stands, coord takes off the GitHub labels that bring CI jobs to this host"
    );
    expect(ofHost()).not.toHaveTextContent("still receive GitHub jobs");
  });

  it("of one registered for the whole organization says that GitHub can still send jobs", async () => {
    await open([ciHost("org-host", [ORG], CLOSES_CI)]);
    expect(ofHost()).toHaveTextContent(
      "GitHub can still send CI jobs to this host"
    );
    expect(ofHost()).not.toHaveTextContent("takes off");
  });

  it("of a workstation whose role takes no CI speaks of the CI hosts linked to it", async () => {
    await open([workstation(CLOSES_CI), REPO_HOST], ["repo-host"]);
    expect(ofBox()).toHaveTextContent("the CI host linked to this machine");
  });

  it("of a CI host linked to such a workstation says so, closed and opened", async () => {
    await open([REPO_HOST, workstation(CLOSES_CI), ORG_HOST], ["repo-host"]);
    // Only the linked one: coord still goes by the other's own role.
    expect(badges()).toHaveLength(1);
    expect(
      badges()[0]!.closest("[data-testid=fleet-roles-row]")
    ).toContainElement(ofHost());
    expect(ofHost()).toHaveTextContent(
      `This host is linked to ${BOX.name}, whose role takes no CI. While that role stands`
    );
  });

  it("gets its badge also when the links arrive after the roles", async () => {
    served = [REPO_HOST, workstation(CLOSES_CI)];
    const { rerender } = render(
      <FleetRolesSection machines={{ state: "loading" }} />
    );
    await screen.findByText("repo-host");
    expect(badges()).toEqual([]);
    rerender(
      <FleetRolesSection machines={parseMachines(linksBody("repo-host"))} />
    );
    expect(badges()).toHaveLength(1);
  });

  it("without the links, or with old ones, the panel says so under the list", async () => {
    served = [REPO_HOST, workstation(CLOSES_CI)];
    const gap = () => screen.queryByTestId("fleet-roles-links-gap");
    const { rerender } = render(
      <FleetRolesSection machines={{ state: "unknown", reason: "403" }} />
    );
    await screen.findByText("repo-host");
    expect(gap()).toHaveTextContent("is not marked");
    const links = parseMachines(linksBody("repo-host"));
    const old = { ...links, refreshError: "timed out" } as MachinesRead;
    rerender(<FleetRolesSection machines={old} />);
    expect(gap()).toHaveTextContent("The rows go by the read before it.");
    expect(badges()).toHaveLength(1);
    rerender(<FleetRolesSection machines={links} />);
    expect(gap()).toBeNull();
  });

  it("of a CI host that has not registered says nothing about labels, also in a list that coord cut", async () => {
    const waiting = {
      ...ciHost("new-host", [], CLOSES_CI),
      registration: "assigned_not_registered",
    };
    fetchMock.mockImplementation(async () =>
      json({ ...rolesBody(waiting), roster_truncated: true })
    );
    render(<FleetRolesSection />);
    fireEvent.click(await screen.findByText("new-host"));
    expect(screen.getByTestId(`fleet-roles-set-${TAKES_ONLY_CI}`)).toBeTruthy();
    expect(ofHost()).toBeNull();
  });

  it("of a machine that takes CI says nothing about labels", async () => {
    await open([workstation(TAKES_CI), REPO_HOST], ["repo-host"]);
    expect(screen.getByTestId(`fleet-roles-set-${CLOSES_CI}`)).toBeTruthy();
    expect(ofBox()).toBeNull();
    expect(badges()).toEqual([]);
  });
});
