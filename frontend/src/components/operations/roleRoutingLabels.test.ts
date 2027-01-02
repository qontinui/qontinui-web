/**
 * What a role change does to GitHub's routing labels, in words (plan
 * `2027-01-02-fleet-roles-panel-says-routing-labels-follow-the-role`): every
 * answer coord can give is read as what it is, each text says what is true for
 * its own machine, and none says more than coord can do.
 */

import { describe, expect, it } from "vitest";
import {
  BOX,
  ORG,
  REPO,
  ciHost,
  linksBody,
  rolesBody,
  workstation,
} from "@/test/fleetRolesFixture";
import {
  DISPATCH_ROLES,
  ROLE_OPENS,
  parseDispatchRoles,
  type DispatchRole,
} from "./fleetDispatchRoles";
import { parseMachines, type MachinesRead } from "./maintenanceWindow";
import {
  ciMove,
  closedThroughLinks,
  describeLabelsAfter,
  describeLabelsBefore,
  describeLabelsStanding,
  describeLinksGap,
  labelsTarget,
  parseRoutingLabels,
  runnerReach,
  unlistedHost,
  type CiMove,
  type LabelsChange,
  type LabelsTarget,
  type RoutingLabelsAnswer,
  type RunnerReach,
} from "./roleRoutingLabels";

// By what a role does, not by its name: a rename must not touch these tests.
const CLOSES_CI = DISPATCH_ROLES.find((r) => !ROLE_OPENS[r].ci)!;
const TAKES_CI = DISPATCH_ROLES.find((r) => ROLE_OPENS[r].ci)!;
const roleFor = (move: CiMove): DispatchRole =>
  move === "closes" ? CLOSES_CI : TAKES_CI;

/** The role list as the page has it, and the machine of that name in it. */
function readRoles(body: object) {
  const roles = parseDispatchRoles(body);
  if (roles.state !== "known")
    throw new Error("the fixture is not a roles read");
  return {
    roles,
    get: (name: string) => roles.machines.find((m) => m.name === name)!,
  };
}

describe("parseRoutingLabels", () => {
  const read = (v: unknown) => parseRoutingLabels({ github_routing_labels: v });

  it("an absent field or an unreadable body is not an answer", () => {
    for (const body of [{ changed: true }, null, undefined, "<html>"])
      expect(parseRoutingLabels(body)).toEqual({ kind: "not_served" });
  });

  it("null means this change touched no labels", () => {
    expect(read(null)).toEqual({ kind: "none" });
  });

  it("coord's own state is read as scheduled, never as done", () => {
    expect(
      read({ state: "reconcile_scheduled", detail: "(plan §D7)" })
    ).toEqual({ kind: "scheduled" });
  });

  it("anything else keeps coord's words", () => {
    const words = (v: unknown) => {
      const answer = read(v);
      return answer.kind === "unrecognised" ? answer.words : answer;
    };
    expect(words({ state: "held", detail: "window open" })).toBe(
      "held: window open"
    );
    expect(words({ state: "held" })).toBe("held");
    expect(words("later")).toBe("later");
    expect(words({ labels: 3 })).toBe('{"labels":3}');
  });
});

describe("ciMove", () => {
  it("moves exactly when the two roles differ on CI; no role counts as Workhorse", () => {
    for (const from of [null, ...DISPATCH_ROLES])
      for (const to of DISPATCH_ROLES) {
        const was = ROLE_OPENS[from ?? "workhorse"].ci;
        const will = ROLE_OPENS[to].ci;
        expect({ from, to, move: ciMove(from, false, to) }).toEqual({
          from,
          to,
          move: was === will ? null : will ? "opens" : "closes",
        });
      }
  });

  it("a role this page does not know may have been either, so it counts as a move", () => {
    expect(ciMove(null, true, TAKES_CI)).toBe("opens");
    expect(ciMove(null, true, CLOSES_CI)).toBe("closes");
  });
});

describe("runnerReach", () => {
  const reach = (host: object, body: object = {}) => {
    const { roles, get } = readRoles({ ...rolesBody(host), ...body });
    return runnerReach(get("host-1"), roles);
  };
  const gone = (scope: string) => ({
    ...ciHost("host-1", [scope]).device_listings[0],
    device_id: "gone",
    registrar_listing: "not_listed",
  });

  it("tells a repository's runner from the organization's", () => {
    expect(reach(ciHost("host-1", [REPO]))).toBe("repositories");
    expect(reach(ciHost("host-1", [REPO, "acme/site"]))).toBe("repositories");
    expect(reach(ciHost("host-1", [ORG]))).toBe("organization");
  });

  it("is uncertain with both kinds, or when coord did not say which", () => {
    expect(reach(ciHost("host-1", [REPO, ORG]))).toBe("uncertain");
    expect(reach(ciHost("host-1", [REPO, null]))).toBe("uncertain");
    expect(reach({ ...ciHost("host-1", []), device_listings: undefined })).toBe(
      "uncertain"
    );
  });

  it("does not count a registration that GitHub no longer lists", () => {
    const host = ciHost("host-1", [REPO]);
    expect(reach({ ...host, device_listings: [gone(REPO)] })).toBe("none");
    expect(
      reach({ ...host, device_listings: [gone(ORG), ...host.device_listings] })
    ).toBe("repositories");
  });

  it("registered, but without a row that says where: uncertain", () => {
    expect(reach(ciHost("host-1", []))).toBe("uncertain");
  });

  it("'no runner' needs a whole list in which every runner has a name", () => {
    const host = {
      ...ciHost("host-1", []),
      registration: "assigned_not_registered",
    };
    expect(reach(host)).toBe("none");
    const { roles } = readRoles(rolesBody());
    expect(runnerReach(null, roles)).toBe("none");
    for (const gap of [
      { roster_truncated: true },
      { roster_truncated: undefined },
      { unidentifiable_ci_runner_rows: 1 },
      { unidentifiable_ci_runner_rows: undefined },
    ]) {
      expect(reach(host, gap)).toBe("uncertain");
      const read = readRoles({ ...rolesBody(), ...gap }).roles;
      expect(unlistedHost("new-host", read, undefined).hosts![0]!.reach).toBe(
        "uncertain"
      );
    }
  });
});

describe("the links between machines and CI hosts", () => {
  const hosts = [
    ciHost("repo-host", [REPO]),
    ciHost("org-host", [ORG]),
    ciHost("other-host", [REPO]),
  ];
  const named = (m: { name: string }) => m.name;
  const target = (machines: MachinesRead | undefined) => {
    const { roles, get } = readRoles(rolesBody(workstation(null), ...hosts));
    return labelsTarget(get(BOX.name), roles, machines, named).hosts;
  };
  const LINKS = parseMachines(linksBody("repo-host"));

  it("a workstation stands for the CI hosts linked to it, a CI host for itself", () => {
    expect(
      target(parseMachines(linksBody("Repo-Host", "org-host", "unseen")))
    ).toEqual([
      { name: "repo-host", reach: "repositories", closedItself: false },
      { name: "org-host", reach: "organization", closedItself: false },
      { name: null, reach: "uncertain", closedItself: false },
    ]);
    expect(target(parseMachines(linksBody()))).toEqual([]);
    const { roles, get } = readRoles(rolesBody(...hosts));
    expect(
      labelsTarget(get("org-host"), roles, undefined, () => "Machine B")
    ).toEqual({
      kind: "host",
      hosts: [
        { name: "Machine B", reach: "organization", closedItself: false },
      ],
      closedThrough: null,
    });
  });

  it("knows which role at the other end of a link takes no CI", () => {
    const at = (own: string | null, other: string | null, name: string) => {
      const { roles, get } = readRoles(
        rolesBody(workstation(other), ciHost("repo-host", [REPO], own))
      );
      return labelsTarget(get(name), roles, LINKS, named);
    };
    expect(at(null, CLOSES_CI, "repo-host").closedThrough).toBe(BOX.name);
    expect(at(null, TAKES_CI, "repo-host").closedThrough).toBeNull();
    expect(at(CLOSES_CI, null, BOX.name).hosts![0]!.closedItself).toBe(true);
    expect(at(TAKES_CI, null, BOX.name).hosts![0]!.closedItself).toBe(false);
    // A name that coord's role list does not have can be linked already.
    const { roles } = readRoles(rolesBody(workstation(CLOSES_CI)));
    for (const [name, owner] of [
      ["Repo-Host", BOX.name],
      ["another", null],
    ] as const)
      expect(unlistedHost(name, roles, LINKS).closedThrough).toBe(owner);
  });

  it("links that were never read are not known, never 'none linked'", () => {
    for (const machines of [
      undefined,
      { state: "loading" } as const,
      { state: "unknown", reason: "r" } as const,
      { ...LINKS, entries: [] } as MachinesRead,
    ])
      expect(target(machines)).toBeNull();
  });

  it("the links from before a failed refresh still count, and the page says that they are old", () => {
    const before = (links: MachinesRead) =>
      ({ ...links, refreshError: "timed out" }) as MachinesRead;
    const old = before(LINKS);
    expect(target(old)).toEqual(target(LINKS));
    // But they cannot say that there is none: one may be linked by now.
    expect(target(before(parseMachines(linksBody())))).toBeNull();
    const gap = (box: string | null, machines: MachinesRead | undefined) =>
      describeLinksGap(readRoles(rolesBody(workstation(box))).roles, machines);
    expect(gap(CLOSES_CI, old)).toContain("The rows go by the read before it.");
    for (const unread of [
      undefined,
      { state: "unknown", reason: "r" } as const,
    ])
      expect(gap(CLOSES_CI, unread)).toContain("is not marked");
    // Nothing is missing, or nothing depends on the links.
    expect(gap(CLOSES_CI, LINKS)).toBeNull();
    expect(gap(CLOSES_CI, { state: "loading" })).toBeNull();
    expect(gap(TAKES_CI, old)).toBeNull();
    expect(gap(null, undefined)).toBeNull();
  });

  it("finds the CI hosts that take no CI only through the machine they are linked to", () => {
    const closedBy = (box: string | null, host: object, links: object) => {
      const { roles } = readRoles(rolesBody(workstation(box), host));
      return [...closedThroughLinks(roles, parseMachines(links))];
    };
    const host = ciHost("host-1", [REPO]);
    const linked = linksBody("HOST-1");
    expect(closedBy(CLOSES_CI, host, linked)).toEqual(["/host-1"]);
    for (const [box, h, links] of [
      [TAKES_CI, host, linked],
      [CLOSES_CI, ciHost("host-1", [REPO], CLOSES_CI), linked],
      [CLOSES_CI, { ...host, registration: "assigned_not_registered" }, linked],
      [CLOSES_CI, host, linksBody("another")],
      [CLOSES_CI, host, {}],
    ] as const)
      expect(closedBy(box, h, links)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The sentences
// ---------------------------------------------------------------------------

/** CI hosts ci-1, ci-2, … of these kinds; the first `closed` by their own role. */
const covered = (reaches: RunnerReach[], closed = 0) =>
  reaches.map((reach, i) => ({
    name: `ci-${i + 1}`,
    reach,
    closedItself: i < closed,
  }));
const host = (
  reach: RunnerReach,
  closedThrough: string | null = null
): LabelsTarget => ({ kind: "host", hosts: covered([reach]), closedThrough });
const box = (...reaches: RunnerReach[]): LabelsTarget => ({
  kind: "workstation",
  hosts: covered(reaches),
  closedThrough: null,
});
const LINKS_NOT_KNOWN: LabelsTarget = { ...box(), hosts: null };

const paragraphs = (move: CiMove, target: LabelsTarget) =>
  describeLabelsBefore(move, roleFor(move), target);
const before = (move: CiMove, target: LabelsTarget) =>
  paragraphs(move, target).join("\n");
const standing = (target: LabelsTarget, ownRole = true) =>
  describeLabelsStanding(target, ownRole);
const after = (
  answer: RoutingLabelsAnswer,
  move: CiMove | null,
  target: LabelsTarget,
  over: Partial<LabelsChange> = {}
) =>
  describeLabelsAfter(answer, {
    name: BOX.name,
    target,
    to: roleFor(move ?? "opens"),
    move,
    listedAsNotApplied: false,
    ...over,
  });
const SCHEDULED: RoutingLabelsAnswer = { kind: "scheduled" };
const NOT_SERVED: RoutingLabelsAnswer = { kind: "not_served" };

describe("a runner registered for the whole organization", () => {
  it("keeps getting jobs, and every text says so and what stops them", () => {
    for (const text of [
      before("closes", host("organization")),
      standing(host("organization")),
      after(SCHEDULED, "closes", host("organization")),
      after(NOT_SERVED, "closes", host("organization")),
    ]) {
      expect(text).toContain("GitHub can still send CI jobs to");
      expect(text).toContain("stop and disable the GitHub runner service");
      expect(text).not.toMatch(/takes? off/);
    }
  });

  it("is never promised its labels back", () => {
    for (const text of [
      before("opens", host("organization")),
      after(SCHEDULED, "opens", host("organization")),
    ]) {
      expect(text).toContain("Coord changes no GitHub labels of");
      expect(text).not.toMatch(/puts? back/);
    }
  });
});

describe("a runner registered in a repository", () => {
  it("loses its labels when CI closes and gets them back when it opens", () => {
    expect(before("closes", host("repositories"))).toContain(
      "Coord takes off the GitHub labels that bring CI jobs to this host."
    );
    expect(before("opens", host("repositories"))).toContain(
      "Coord puts back the GitHub labels it took off this host"
    );
    expect(standing(host("repositories"))).toContain(
      "While this role stands, coord takes off the GitHub labels that bring CI jobs to this host"
    );
    expect(standing(host("repositories"))).toContain(
      "Coord does not stop the GitHub runner services"
    );
  });

  it("the note after saving says started, not done, and where the result shows", () => {
    for (const [move, words] of [
      ["closes", "Coord will now take off the GitHub labels"],
      ["opens", "Coord will now put back the GitHub labels"],
    ] as const) {
      const text = after(SCHEDULED, move, host("repositories"));
      expect(text).toContain(words);
      expect(text).toContain("Not confirmed yet");
      expect(text).toContain("The cards of box-1 in the Machines list");
    }
  });

  it("every text about closing says once which labels always stay on, and that jobs still come by them", () => {
    const always =
      "Labels such as self-hosted, Linux, X64 and qontinui-host-… always stay on";
    const target = host("repositories");
    for (const [text, soWhat] of [
      [before("closes", target), "So GitHub can still send some jobs until"],
      [standing(target), "So GitHub can still send some jobs until"],
      [
        after(SCHEDULED, "closes", target),
        "so a job that asks only for those can still come.",
      ],
    ] as const) {
      expect(text!.split(always)).toHaveLength(2);
      expect(text).toContain(soWhat);
    }
    for (const text of [
      before("opens", target),
      after(SCHEDULED, "opens", target),
    ])
      expect(text).not.toContain(always);
  });

  it("the new role gives the direction, not this page's older picture", () => {
    expect(
      after(SCHEDULED, null, host("repositories"), { to: CLOSES_CI })
    ).toContain("will now take off");
  });
});

describe("what coord leaves as it is", () => {
  const COORD_CHANGES = [
    host("repositories"),
    host("uncertain"),
    box("repositories"),
    box("organization", "repositories", "none"),
    LINKS_NOT_KNOWN,
  ];

  it("stands in every text that says labels come off", () => {
    for (const target of COORD_CHANGES) {
      for (const text of [before("closes", target), standing(target)]) {
        expect(text).toContain("so does a label that no other online runner");
        expect(text).toContain("registers again for every job");
      }
      expect(after(SCHEDULED, "closes", target)).toContain(
        "some labels may stay on"
      );
    }
    // And where no runner is registered yet: the role reaches one that comes
    // later, wherever that one registers.
    for (const target of [host("none"), box("none")]) {
      const text = before("closes", target);
      expect(text).toContain("If one registers later, coord takes off");
      expect(text).toContain("so does a label that no other online runner");
      expect(text).toContain("registered for the whole organization or that");
    }
  });

  it("names the organization's runners while it is not known where one is registered", () => {
    const limit = "a runner that is registered for the whole organization or";
    for (const target of [
      host("uncertain"),
      box("repositories", "uncertain"),
      // A runner that registers later may be the organization's too.
      box("repositories", "none"),
      LINKS_NOT_KNOWN,
    ])
      expect(before("closes", target)).toContain(limit);
    expect(before("closes", host("repositories"))).not.toContain(limit);
  });

  it("promises the labels back only as far as coord can keep it, and only as a start", () => {
    for (const move of ["closes", "opens"] as const)
      for (const target of COORD_CHANGES) {
        const text = before(move, target);
        expect(text).toContain("unless it has another reason to keep them off");
        expect(text).toContain("Saving only starts this.");
        for (const byHand of ["took off by hand stay off", "stays stopped"])
          expect(text.includes(byHand)).toBe(move === "opens");
      }
  });

  it("is not said to start now where the role at the other end has started it", () => {
    const linked = (closed: number): LabelsTarget => ({
      ...box(),
      hosts: covered(["repositories", "repositories"], closed),
    });
    for (const [target, starts] of [
      [host("repositories", BOX.name), false],
      [linked(2), false],
      [linked(1), true],
      [host("repositories"), true],
    ] as const) {
      const text = before("closes", target);
      expect(text).toContain("Coord takes off the GitHub labels");
      expect(text.includes("Saving only starts this.")).toBe(starts);
      expect(after(SCHEDULED, "closes", target)).toMatch(
        starts
          ? /^Coord will now take off .*(box-1|linked to box-1)\. Not confirmed yet/
          : /^Coord takes off .*box-1 and checks again now\. Not confirmed yet/
      );
    }
  });
});

describe("a workstation", () => {
  it("counts the linked hosts of each kind, what is left for a person first", () => {
    const mixed = box("organization", "repositories", "organization", "none");
    const [stuck, reached, missing] = paragraphs("closes", mixed);
    expect(stuck).toContain(
      "GitHub can still send CI jobs to 2 of the 4 CI hosts linked to this machine (ci-1 and ci-3),"
    );
    expect(reached).toContain(
      "CI jobs to 1 of the 4 CI hosts linked to this machine."
    );
    expect(missing).toBe(
      "Coord knows no GitHub runner for 1 of the 4 CI hosts linked to this machine (ci-4). If one registers later, coord does the same there."
    );
    const note = after(SCHEDULED, "closes", mixed);
    expect(note).toMatch(/^GitHub can still send .* 2 of the 4 CI hosts/);
    expect(note).toContain("CI jobs to 1 of the 4 CI hosts linked to box-1.");
    for (const text of [note, standing(mixed)])
      expect(text).toMatch(
        /Coord knows no GitHub runner for 1 of the 4 CI hosts linked to (box-1|this machine) \(ci-4\), so no GitHub labels change there yet\.$/
      );
  });

  it("names them all when they are of one kind, and says when they are not known", () => {
    expect(before("closes", box("repositories", "repositories"))).toContain(
      "CI jobs to the 2 CI hosts linked to this machine."
    );
    expect(before("closes", box("organization"))).toContain(
      "CI jobs to the CI host linked to this machine (ci-1),"
    );
    expect(before("closes", LINKS_NOT_KNOWN)).toContain(
      "CI jobs to any CI host linked to this machine."
    );
  });

  it("says which hosts a person has to go to, three names at most", () => {
    const five = box(...Array<RunnerReach>(5).fill("organization"));
    for (const text of [
      before("closes", five),
      before("opens", five),
      standing(five),
    ])
      expect(text).toContain(
        "the 5 CI hosts linked to this machine (ci-1, ci-2, ci-3 and 2 more), because"
      );
    expect(
      after(SCHEDULED, "closes", box("repositories", "organization"))
    ).toMatch(/1 of the 2 CI hosts linked to box-1 \(ci-2\), because/);
  });

  it("without a linked CI host, no labels change and the reason is said", () => {
    for (const text of [
      before("closes", box()),
      before("opens", box()),
      standing(box()),
      after(SCHEDULED, "closes", box()),
    ]) {
      expect(text).toContain("No CI host is linked to");
      expect(text).toContain("so no GitHub labels change.");
    }
  });

  it("whose CI hosts have no runner that coord knows has nothing to change yet", () => {
    const none = box("none", "none");
    for (const text of [standing(none), after(SCHEDULED, "closes", none)])
      expect(text).toMatch(
        /^Coord knows no GitHub runner for the 2 CI hosts linked to (box-1|this machine) \(ci-1 and ci-2\), so no GitHub labels change there yet\.$/
      );
    for (const text of [before("opens", none), after(SCHEDULED, "opens", none)])
      expect(text).toContain("so no GitHub labels change there.");
  });

  it("has a CI-node switch that follows too, where settings are saved; a CI host has none", () => {
    expect(before("closes", box())).toContain(
      "If CI-node settings are saved for this machine, its own CI-node switch is turned off."
    );
    expect(before("opens", box())).toContain(
      "If CI-node settings are saved for this machine, its own CI-node switch goes back to how it was set."
    );
    for (const move of ["closes", "opens"] as const)
      expect(before(move, host("repositories"))).not.toContain("switch");
  });
});

describe("where the role at the other end still takes no CI", () => {
  it("a CI host opened under such a machine: which role that is, and nothing about labels or services", () => {
    for (const reach of [
      "repositories",
      "uncertain",
      "organization",
      "none",
    ] as const) {
      const target = host(reach, BOX.name);
      const note = (answer: RoutingLabelsAnswer, move: CiMove | null) =>
        after(answer, move, target, { name: "ci-1" });
      for (const [text, self] of [
        [before("opens", target), "this host"],
        [note(SCHEDULED, "opens"), "ci-1"],
        // Its own role took CI all along, so nothing moves. It is closed there
        // all the same.
        [describeLabelsBefore(null, TAKES_CI, target).join(), "this host"],
        [note({ kind: "none" }, null), "ci-1"],
      ] as const)
        expect(text).toBe(
          `The role of box-1, which ${self} is linked to, still takes no CI. ` +
            `Change it too if ${self} should take CI again.`
        );
      for (const text of [
        before("closes", target),
        describeLabelsBefore(null, CLOSES_CI, target).join(),
      ])
        expect(text).not.toContain("still takes no CI");
    }
  });

  it("a workstation opened over CI hosts whose own role takes no CI: those are counted and named", () => {
    const over = (closed: number, ...reaches: RunnerReach[]) => ({
      ...box(),
      hosts: covered(reaches, closed),
    });
    const [kept, reached] = paragraphs(
      "opens",
      over(1, "repositories", "repositories")
    );
    expect(kept).toBe(
      "The role of 1 of the 2 CI hosts linked to this machine (ci-1) still takes no CI. Change it too if that host should take CI again."
    );
    expect(reached).toContain(
      "it took off 1 of the 2 CI hosts linked to this machine,"
    );
    const all = before("opens", over(2, "repositories", "uncertain"));
    expect(all).toContain(
      "The roles of the 2 CI hosts linked to this machine (ci-1 and ci-2) still take no CI. Change them too if those hosts should take CI again."
    );
    expect(all).not.toMatch(/puts back/);
    // Only the organization's host that takes CI by its own role is started.
    const [stuck, keptToo] = paragraphs(
      "opens",
      over(1, "organization", "organization")
    );
    expect(stuck).toMatch(/\(ci-2\), because .* enable and start it again\.$/);
    expect(keptToo).toContain("(ci-1) still takes no CI.");
    // A missing runner is not the only thing that keeps CI away from a host.
    const idle = before("opens", over(1, "none", "repositories"));
    expect(idle).toContain("(ci-1) still takes no CI.");
    expect(idle).not.toContain("Coord knows no GitHub runner");
  });
});

describe("a CI host without a runner that coord knows", () => {
  it("has nothing to change yet, and nothing to say in its row", () => {
    expect(after(SCHEDULED, "closes", host("none"))).toBe(
      "Coord knows no GitHub runner for box-1, so no GitHub labels change there yet."
    );
    expect(before("opens", host("none"))).toBe(
      "Coord knows no GitHub runner for this host, so no GitHub labels change there."
    );
    expect(standing(host("none"))).toBeNull();
  });
});

describe("a CI host that takes no CI through the machine it is linked to", () => {
  it("names that machine, and speaks of that machine's role", () => {
    expect(standing(host("repositories", BOX.name), false)).toMatch(
      /^This host is linked to box-1, whose role takes no CI\. While that role stands,/
    );
    expect(standing(host("none", BOX.name), false)).toBe(
      "This host is linked to box-1, whose role takes no CI."
    );
    // Closed by both: its own role is the nearer reason.
    expect(standing(host("repositories", BOX.name))).toMatch(
      /^While this role stands,/
    );
  });
});

describe("when there is nothing to start", () => {
  it("says nothing before a change that leaves CI as it is", () => {
    const shut: LabelsTarget = {
      ...box(),
      hosts: covered(["repositories"], 1),
    };
    for (const target of [host("repositories"), box("organization"), shut]) {
      expect(describeLabelsBefore(null, TAKES_CI, target)).toEqual([]);
      expect(after({ kind: "none" }, null, target)).toBeNull();
    }
  });

  it("says nothing after coord said that no label moves, or when CI never moved", () => {
    expect(after({ kind: "none" }, "closes", host("organization"))).toBeNull();
    expect(after(NOT_SERVED, null, host("repositories"))).toBeNull();
  });
});

describe("an answer that is not the expected one", () => {
  it("no answer about a change that moved CI is said, not passed over", () => {
    for (const move of ["closes", "opens"] as const)
      expect(after(NOT_SERVED, move, box("repositories"))).toContain(
        "Coord did not say what happens to the GitHub labels of the CI host linked to box-1."
      );
  });

  it("an older coord's own 'not changed' line is not said twice", () => {
    expect(
      after(NOT_SERVED, "closes", host("repositories"), {
        listedAsNotApplied: true,
      })
    ).toBeNull();
  });

  it("an answer this page does not know shows coord's words", () => {
    const text = after(
      { kind: "unrecognised", words: "held: window open" },
      "closes",
      host("repositories")
    );
    expect(text).toContain("in a way this page does not know");
    expect(text).toContain("(coord: held: window open)");
  });
});
