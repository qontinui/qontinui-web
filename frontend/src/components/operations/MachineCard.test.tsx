import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import {
  CI_RUNNER_DRAIN_SCOPE,
  MachineCard,
  runnerHealthState,
} from "./MachineCard";
import { FixedPresentationMode } from "@/components/presentation/PresentationModeProvider";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { MachineGroup, SymbolClaim, VolumeReading } from "./types";
import type { MachineMaintenanceView } from "./maintenanceWindow";
import type { Runner } from "@qontinui/shared-types";

/**
 * MachineCard — device-hardware-only after Phase 5 of
 * `2026-05-22-coord-native-session-coordination.md`. The
 * `currentActivity` + `currentlyEditing` sub-lines moved to
 * `/sessions`; these tests now lock in their absence so a future
 * refactor doesn't accidentally re-render them.
 */

function symbolClaim(resource_key: string, ttl: number): SymbolClaim {
  return {
    kind: "symbol",
    machine_id: "00000000-0000-0000-0000-000000000001",
    resource_key,
    ttl_seconds: ttl,
  };
}

function mockRunner(id = "r1"): Runner {
  // Minimal Runner shape — only the props MachineCard reads. The
  // canonical Runner type from `@qontinui/shared-types` has many
  // optional fields; cast through unknown to keep the test fixture
  // tight.
  return {
    id,
    name: `runner-${id}`,
    hostname: "test-host",
    port: 9876,
    derivedStatus: "healthy",
    lastHeartbeat: new Date().toISOString(),
    os: "linux",
    osVersion: "ubuntu-22.04",
  } as unknown as Runner;
}

function baseGroup(overrides: Partial<MachineGroup> = {}): MachineGroup {
  return {
    hostname: "test-host",
    runners: [mockRunner()],
    claudeSessions: [],
    currentActivity: undefined,
    currentlyEditing: undefined,
    // Disk telemetry is REQUIRED on `MachineGroup` — the default fixture is
    // deliberately the honest "we could not look it up" state, not an empty
    // volume list.
    volumes: {
      state: "unknown",
      reason: "test fixture: no telemetry configured",
    },
    ...overrides,
  };
}

function renderCard(group: MachineGroup, nowMs?: number) {
  return render(
    <TooltipProvider>
      <MachineCard machine={group} nowMs={nowMs} />
    </TooltipProvider>
  );
}

describe("MachineCard — device-hardware-only render", () => {
  it("renders the hostname and runner row", () => {
    const { getByText, container } = renderCard(baseGroup());
    expect(getByText("test-host")).not.toBeNull();
    expect(
      container.querySelector("[data-operations-machine-card]")
    ).not.toBeNull();
  });

  it("does NOT render the Phase 1.3 current-activity sub-line", () => {
    // currentActivity now ignored even when present — surface lives at /sessions.
    renderCard(
      baseGroup({
        currentActivity: {
          device_id: "00000000-0000-0000-0000-000000000001",
          hostname: "test-host",
          current_task: "phase X work",
          current_repo: "qontinui-web",
          current_branch: "main",
          free_text: null,
          details: {},
          tenant_id: null,
          updated_at: new Date().toISOString(),
        },
      })
    );
    expect(
      document.querySelector("[data-operations-current-activity]")
    ).toBeNull();
  });

  it("does NOT render the Phase 4.4 currently-editing sub-line", () => {
    renderCard(
      baseGroup({
        currentlyEditing: [
          symbolClaim("repo:src/main.rs:foo", 290),
          symbolClaim("repo:src/lib.rs:bar", 280),
        ],
      })
    );
    expect(
      document.querySelector("[data-operations-currently-editing]")
    ).toBeNull();
  });

  it("renders the Claude Code session list", () => {
    const { getByText } = renderCard(
      baseGroup({
        claudeSessions: [
          {
            pid: 12345,
            working_directory: "/home/user/qontinui-root",
            started_at: new Date().toISOString(),
          },
        ],
      })
    );
    expect(getByText(/PID 12345/)).not.toBeNull();
  });

  it("shows the empty-state copy when no Claude sessions are present", () => {
    const { getByText } = renderCard(baseGroup());
    expect(getByText(/No active sessions/i)).not.toBeNull();
  });
});

/**
 * Disk monitoring Phase 1 (plan
 * `2026-08-07-product-disk-monitoring-and-cleanup.md` steps 10-11).
 *
 * These tests are the honesty rules, not decoration: a device with no
 * telemetry must render UNKNOWN — never `0`, never green — and a stale
 * reading must render its age.
 */
describe("MachineCard — free disk space", () => {
  it("renders per-volume free/total, percent free, and a relative age", () => {
    const { container, getByText } = renderCard(
      baseGroup({
        volumes: {
          state: "reported",
          deviceId: "00000000-0000-0000-0000-000000000001",
          volumes: [
            {
              volume: "D:",
              total_bytes: 4 * 1024 ** 4, // 4 TiB
              free_bytes: 1024 ** 3, // 1 GiB — critical band
              observed_at: new Date(Date.now() - 30_000).toISOString(),
            },
          ],
        },
      })
    );

    const section = container.querySelector("[data-operations-machine-disk]");
    expect(section).not.toBeNull();
    expect(section?.getAttribute("data-disk-state")).toBe("reported");
    expect(
      container.querySelector('[data-operations-volume="D:"]')
    ).not.toBeNull();
    expect(getByText(/1\.0 GiB free/)).not.toBeNull();
    expect(getByText(/4\.0 TiB/)).not.toBeNull();
    // 1 GiB of 4 TiB → 0.0 % free (rounded), and it must be LABELLED as a
    // percentage of a known total, not silently omitted.
    expect(getByText(/% free/)).not.toBeNull();
    expect(getByText(/measured .* ago/)).not.toBeNull();
  });

  it("marks a stale reading STALE and still shows its age", () => {
    const { getByText } = renderCard(
      baseGroup({
        volumes: {
          state: "reported",
          deviceId: "00000000-0000-0000-0000-000000000001",
          volumes: [
            {
              volume: "C:",
              total_bytes: 512 * 1024 ** 3,
              free_bytes: 400 * 1024 ** 3,
              observed_at: new Date(Date.now() - 6 * 3600_000).toISOString(),
            },
          ],
        },
      })
    );
    expect(getByText(/stale/i)).not.toBeNull();
    expect(getByText(/measured 6h ago/)).not.toBeNull();
  });

  it("renders UNKNOWN — never 0, never green — for a device that never reported", () => {
    const { container, getByText } = renderCard(
      baseGroup({
        volumes: {
          state: "never_reported",
          deviceId: "00000000-0000-0000-0000-000000000001",
        },
      })
    );
    const section = container.querySelector("[data-operations-machine-disk]");
    expect(section?.getAttribute("data-disk-state")).toBe("never_reported");
    expect(getByText(/^Unknown$/i)).not.toBeNull();
    expect(getByText(/never reported disk telemetry/i)).not.toBeNull();
    // The fabricated-zero regression: no byte figure at all is rendered.
    expect(section?.textContent ?? "").not.toMatch(/0 B|0 GiB|0% free/);
    expect(section?.querySelector(".bg-green-500")).toBeNull();
  });

  it("renders UNKNOWN with the READ's reason when the telemetry read failed", () => {
    const { container, getByText } = renderCard(
      baseGroup({
        volumes: {
          state: "unknown",
          reason: "The fleet-volumes read returned HTTP 502.",
        },
      })
    );
    const section = container.querySelector("[data-operations-machine-disk]");
    expect(section?.getAttribute("data-disk-state")).toBe("unknown");
    expect(getByText(/HTTP 502/)).not.toBeNull();
    // A failed read must NOT be worded as a fact about the device.
    expect(section?.textContent ?? "").not.toMatch(/never reported/i);
  });

  it("renders the PARTIAL-read reason without any never-reported claim", () => {
    // The per-card half of the partly-readable-response fix: a machine the
    // skipped rows might have covered gets `unknown` carrying the read's
    // reason, and the card must not word that as a fact about the device.
    const { container, getByText } = renderCard(
      baseGroup({
        volumes: {
          state: "unknown",
          reason:
            "The fleet-volumes read was only PARTLY readable: 2 rows named " +
            "no device and had to be skipped, and any of them could have " +
            'been this machine\'s. So this is NOT "never reported" -- it is ' +
            '"we could not read the whole answer".',
        },
      })
    );
    const section = container.querySelector("[data-operations-machine-disk]");
    expect(section?.getAttribute("data-disk-state")).toBe("unknown");
    expect(getByText(/only PARTLY readable/)).not.toBeNull();
    expect(section?.textContent ?? "").not.toMatch(/0 B|0 GiB|0% free/);
    expect(section?.querySelector(".bg-green-500")).toBeNull();
  });

  it("never renders a non-numeric free-space figure as green", () => {
    const { container, getByText } = renderCard(
      baseGroup({
        volumes: {
          state: "reported",
          deviceId: "00000000-0000-0000-0000-000000000001",
          volumes: [
            {
              volume: "F:",
              total_bytes: 512 * 1024 ** 3,
              // Coord served no numeric free_bytes — the parser keeps it NaN
              // rather than coercing it to 0.
              free_bytes: Number.NaN,
              observed_at: new Date().toISOString(),
            },
          ],
        },
      })
    );
    const row = container.querySelector('[data-operations-volume="F:"]');
    expect(getByText(/unknown free/)).not.toBeNull();
    expect(row?.querySelector(".bg-green-500")).toBeNull();
    expect(row?.innerHTML ?? "").not.toMatch(/text-green-500/);
    expect(row?.textContent ?? "").not.toMatch(/0 B free/);
  });

  it("says so when the total is unusable instead of rendering a 0% bar", () => {
    const { container, getByText } = renderCard(
      baseGroup({
        volumes: {
          state: "reported",
          deviceId: "00000000-0000-0000-0000-000000000001",
          volumes: [
            {
              volume: "E:",
              total_bytes: 0,
              free_bytes: 0,
              observed_at: null,
            },
          ],
        },
      })
    );
    expect(getByText(/Capacity unknown/i)).not.toBeNull();
    expect(getByText(/percent free: unknown/i)).not.toBeNull();
    expect(getByText(/measurement time unknown/i)).not.toBeNull();
    expect(
      container.querySelector('[data-operations-volume="E:"] .bg-green-500')
    ).toBeNull();
  });
});

describe("MachineCard — inodes", () => {
  const TMP: VolumeReading = {
    volume: "/tmp",
    total_bytes: 252 * 1024 ** 3,
    free_bytes: 224 * 1024 ** 3,
    observed_at: new Date().toISOString(),
    purpose: "temp",
    projected_danger: false,
    inode_grade: "breach",
    inodes_total: 1_048_576,
    inodes_free: 0,
    inodes_pct_used: 100,
    inodes_unknown_reason: null,
  };
  const rowFor = (over: Partial<VolumeReading>) => {
    const { container } = renderCard(
      baseGroup({
        volumes: {
          state: "reported",
          deviceId: "00000000-0000-0000-0000-000000000001",
          volumes: [{ ...TMP, ...over }],
        },
      })
    );
    return container.querySelector("[data-volume-severity]")!;
  };

  it("fails a mount with no inodes left and most bytes free, and names inodes", () => {
    const row = rowFor({});
    expect(row.getAttribute("data-volume-severity")).toBe("critical");
    expect(row.querySelector(".bg-red-500")).not.toBeNull();
    expect(row.querySelector(".bg-green-500")).toBeNull();
    expect(row.textContent).toContain("Low on inodes");
    expect(row.textContent).toContain("Inodes 100% used (0 of 1,048,576 free)");
  });

  it("says unknown, with the reason, for a null reading", () => {
    const row = rowFor({
      inode_grade: "unknown",
      inodes_total: null,
      inodes_free: null,
      inodes_pct_used: null,
      inodes_unknown_reason: "inode_limit_not_reported",
    });
    expect(row.textContent).toContain(
      "Inodes unknown: this filesystem reports no inode limit"
    );
    expect(row.textContent).not.toMatch(/0% used|Low on/);
  });

  it("tags a full read-only mount instead of calling it low", () => {
    const row = rowFor({
      read_only: true,
      free_bytes: 0,
      inode_grade: "ok",
    });
    expect(row.getAttribute("data-volume-severity")).toBe("ok");
    expect(row.textContent).toContain("/tmp temp read-only");
    expect(row.textContent).not.toContain("Low on");
    expect(rowFor({}).textContent).not.toContain("read-only");
  });

  it("shows some red when almost no bytes are used", () => {
    const fill = rowFor({ free_bytes: TMP.total_bytes }).querySelector(
      ".bg-red-500"
    )!;
    expect((fill as HTMLElement).style.width).toBe("0%");
    expect(fill.classList.contains("min-w-2")).toBe(true);
  });

  it("drops the mount and the runner's reason while presenting", () => {
    const { container } = render(
      <TooltipProvider>
        <FixedPresentationMode presenting>
          <MachineCard
            machine={baseGroup({
              volumes: {
                state: "reported",
                deviceId: "00000000-0000-0000-0000-000000000001",
                volumes: [
                  {
                    ...TMP,
                    volume: "/srv/acme (mount unresolved)",
                    inode_grade: "unknown",
                    inodes_unknown_reason: "no mount for /srv/acme",
                  },
                ],
              },
            })}
          />
        </FixedPresentationMode>
      </TooltipProvider>
    );
    const row = container.querySelector("[data-volume-severity]")!;
    expect(row.textContent).toContain("Inodes unknown");
    expect(row.outerHTML).not.toContain("acme");
  });
});

describe("MachineCard — HealthDot third state", () => {
  it("renders healthy and unhealthy runners as distinct filled dots", () => {
    const { container } = renderCard(
      baseGroup({
        runners: [
          mockRunner("r-healthy"),
          {
            ...mockRunner("r-bad"),
            derivedStatus: "unhealthy",
          } as unknown as Runner,
        ],
      })
    );
    expect(
      container.querySelector('[data-operations-health-dot="healthy"]')
    ).not.toBeNull();
    expect(
      container.querySelector('[data-operations-health-dot="unhealthy"]')
    ).not.toBeNull();
  });

  it("renders a runner that has NEVER reported as unknown, not unhealthy", () => {
    const { container } = renderCard(
      baseGroup({
        runners: [
          {
            ...mockRunner("r-never"),
            derivedStatus: undefined,
            lastHeartbeat: null,
          } as unknown as Runner,
        ],
      })
    );
    const dot = container.querySelector(
      '[data-operations-health-dot="unknown"]'
    );
    expect(dot).not.toBeNull();
    expect(
      container.querySelector('[data-operations-health-dot="unhealthy"]')
    ).toBeNull();
    // Visually distinct from unhealthy: no red fill, and the tooltip label
    // says never-reported explicitly.
    expect(dot?.getAttribute("class") ?? "").not.toMatch(/text-red-500/);
    expect(dot?.getAttribute("aria-label") ?? "").toMatch(/NEVER reported/);
  });

  // The per-runner dot and the machine-card HEADER dot must agree, and the
  // header is the one the eye lands on. Before this, a machine whose only
  // runner had never heartbeated rendered a muted per-runner dot AND a solid
  // red header labelled "No runners healthy" — announcing a problem that
  // nothing had reported.
  it("renders the HEADER dot as muted-unknown when every runner has never reported", () => {
    const { container } = renderCard(
      baseGroup({
        runners: [
          {
            ...mockRunner("r-never"),
            derivedStatus: undefined,
            lastHeartbeat: null,
          } as unknown as Runner,
        ],
      })
    );
    const header = container.querySelector("[data-operations-machine-health]");
    expect(header).not.toBeNull();
    expect(header?.getAttribute("data-operations-machine-health")).toBe(
      "unknown"
    );
    expect(header?.getAttribute("class") ?? "").not.toMatch(/bg-red-500/);
    expect(header?.getAttribute("class") ?? "").toMatch(/bg-muted-foreground/);
    const label = header?.getAttribute("aria-label") ?? "";
    expect(label).toMatch(/never-reported is NOT unhealthy/i);
    expect(label).toMatch(/has ever reported its health/i);
    expect(label).not.toBe("No runners healthy");
  });

  it("still renders the HEADER dot red when a runner is genuinely unhealthy", () => {
    const { container } = renderCard(
      baseGroup({
        runners: [
          {
            ...mockRunner("r-bad"),
            derivedStatus: "unhealthy",
          } as unknown as Runner,
        ],
      })
    );
    const header = container.querySelector("[data-operations-machine-health]");
    expect(header?.getAttribute("data-operations-machine-health")).toBe(
      "unhealthy"
    );
    expect(header?.getAttribute("class") ?? "").toMatch(/bg-red-500/);
  });

  it("names the never-reported runners when only SOME are unhealthy", () => {
    const { container } = renderCard(
      baseGroup({
        runners: [
          {
            ...mockRunner("r-bad"),
            derivedStatus: "unhealthy",
          } as unknown as Runner,
          {
            ...mockRunner("r-never"),
            derivedStatus: undefined,
            lastHeartbeat: null,
          } as unknown as Runner,
        ],
      })
    );
    const header = container.querySelector("[data-operations-machine-health]");
    expect(header?.getAttribute("data-operations-machine-health")).toBe(
      "unhealthy"
    );
    expect(header?.getAttribute("aria-label") ?? "").toMatch(
      /1 of 2 unhealthy, the rest have never reported/i
    );
  });

  it("renders the HEADER dot green only when every runner is healthy", () => {
    const { container } = renderCard(baseGroup());
    const header = container.querySelector("[data-operations-machine-health]");
    expect(header?.getAttribute("data-operations-machine-health")).toBe(
      "healthy"
    );
    expect(header?.getAttribute("class") ?? "").toMatch(/bg-green-500/);
  });

  it("renders the HEADER dot muted for a machine with NO runners", () => {
    const { container } = renderCard(baseGroup({ runners: [] }));
    const header = container.querySelector("[data-operations-machine-health]");
    expect(header?.getAttribute("data-operations-machine-health")).toBe(
      "empty"
    );
    expect(header?.getAttribute("class") ?? "").toMatch(/bg-muted-foreground/);
  });

  it("classifies runner health states", () => {
    expect(runnerHealthState(mockRunner())).toBe("healthy");
    expect(
      runnerHealthState({
        ...mockRunner(),
        derivedStatus: "offline",
      } as unknown as Runner)
    ).toBe("unhealthy");
    expect(
      runnerHealthState({
        ...mockRunner(),
        lastHeartbeat: null,
        derivedStatus: "offline",
      } as unknown as Runner)
    ).toBe("unknown");
    expect(
      runnerHealthState({
        ...mockRunner(),
        derivedStatus: "unknown",
      } as unknown as Runner)
    ).toBe("unknown");
  });
});

/**
 * Phase 2 of `2026-08-25-coord-console-intent-and-devops-sections` gave this
 * card an optional CI-capacity block. The prop is optional because only ONE
 * list supplies it — the Dev Ops Overview, which reads the devenv machine
 * roster. The pipeline page's `FleetOverview` does not, and a card built
 * without that read must render nothing about the join: an absence of the READ
 * is not a fact about the machine, and "no machine record linked" on a page
 * that never looked would be a fabricated one.
 */
describe("MachineCard — CI capacity", () => {
  it("renders no CI-capacity block when the list was built without the read", () => {
    const { container } = renderCard(
      baseGroup({ coordHealth: { matched: true, device_id: "d-1" } })
    );
    expect(container.querySelector("[data-ci-capacity]")).toBeNull();
    expect(container.querySelector("[data-testid='ci-node-panel']")).toBeNull();
  });

  it("renders the join it is given, and nothing it had to guess", () => {
    const { container } = render(
      <TooltipProvider>
        <MachineCard
          machine={baseGroup({
            coordHealth: { matched: true, device_id: "d-1" },
          })}
          ciCapacity={{ state: "no_machine", deviceId: "d-1" }}
        />
      </TooltipProvider>
    );
    const notice = container.querySelector('[data-ci-capacity="no_machine"]');
    expect(notice).not.toBeNull();
    // Prose and a way out — not a greyed-out control that reads as "CI is off".
    expect(notice?.textContent ?? "").toMatch(/enrol it under/i);
    expect(container.querySelector("[disabled]")).toBeNull();
  });
});

/**
 * Plan `2026-09-14-credential-posture-second-residuals` Phase 4: the runner's
 * `coord_credential` bag is evidence only while its row is younger than the
 * report's staleness bound. A runner offline for days still carries its last
 * `ok: true`, and the card must not read that as `credential live`.
 */
describe("MachineCard — a stale coord-credential report", () => {
  function activity(updatedAt: string) {
    return {
      device_id: "00000000-0000-0000-0000-000000000001",
      hostname: "test-host",
      current_task: null,
      current_repo: null,
      current_branch: null,
      free_text: null,
      details: { coord_credential: { ok: true, reason: null } },
      tenant_id: null,
      updated_at: updatedAt,
    };
  }

  function credentialBadge(container: HTMLElement): HTMLElement | null {
    return container.querySelector("[data-operations-coord-credential]");
  }

  it("renders an ok: true report past its bound as credential unknown", () => {
    const threeDaysAgo = new Date(
      Date.now() - 3 * 24 * 60 * 60 * 1_000
    ).toISOString();
    const { container } = renderCard(
      baseGroup({ currentActivity: activity(threeDaysAgo) })
    );
    const badge = credentialBadge(container);
    expect(badge).toHaveAttribute(
      "data-operations-coord-credential",
      "unknown"
    );
    expect(badge).toHaveAttribute(
      "data-operations-coord-credential-measured",
      "false"
    );
    expect(badge).toHaveTextContent("credential unknown");
    expect(badge).not.toHaveTextContent("credential live");
  });

  it("renders the same report inside its bound as credential live", () => {
    const { container } = renderCard(
      baseGroup({ currentActivity: activity(new Date().toISOString()) })
    );
    expect(credentialBadge(container)).toHaveTextContent("credential live");
  });

  // The Dev Ops Overview hands every row its ticking clock, so staleness is
  // judged on the page's clock and not on whatever `Date.now()` reads at
  // render — the strip uses that same clock, and the two must agree.
  it("judges staleness on the nowMs it is given, not on Date.now()", () => {
    const justNow = new Date().toISOString();
    const { container } = renderCard(
      baseGroup({ currentActivity: activity(justNow) }),
      Date.parse(justNow) + 901_000
    );
    expect(credentialBadge(container)).toHaveAttribute(
      "data-operations-coord-credential",
      "unknown"
    );
  });
});

/**
 * A GitHub Actions runner registration IS drainable — coord's merge scheduler
 * stops counting a drained `ci_runner` device as merge-slot capacity — but
 * GitHub keeps routing jobs to it by label. The card must say both halves, and
 * decide from coord's own capability read rather than the CI-runner mirror.
 */
describe("MachineCard — CI-runner drain scope", () => {
  it("states what a drain does and does not do on a CI-runner device", () => {
    const { container } = renderCard(
      baseGroup({
        coordHealth: { matched: true, device_id: "d-1", ciRunner: true },
      })
    );
    const note = container.querySelector(
      "[data-testid='ci-runner-drain-scope']"
    );
    expect(note?.textContent).toBe(CI_RUNNER_DRAIN_SCOPE);
    expect(CI_RUNNER_DRAIN_SCOPE).toMatch(/merge-capacity/);
    expect(CI_RUNNER_DRAIN_SCOPE).toMatch(/routing labels at GitHub/);
    expect(CI_RUNNER_DRAIN_SCOPE).toMatch(/Maintenance page/);
  });

  it("says nothing of the kind for a device coord does not call a CI runner", () => {
    const { container } = renderCard(
      baseGroup({ coordHealth: { matched: true, device_id: "d-1" } })
    );
    expect(
      container.querySelector("[data-testid='ci-runner-drain-scope']")
    ).toBeNull();
  });
});

describe("MachineCard — coord state badge for CI registrations", () => {
  const NOW = Date.parse("2026-11-10T12:00:00Z");
  const badge = (container: HTMLElement) =>
    container.querySelector("[data-coord-state]");

  it("ages a ci_unrefreshed registration from last_seen_at", () => {
    const { container } = renderCard(
      baseGroup({
        coordHealth: {
          matched: true,
          device_id: "d-1",
          state: "ci_unrefreshed",
          last_seen_at: "2026-11-10T11:55:00Z",
        },
      }),
      NOW
    );
    expect(badge(container)?.getAttribute("data-coord-state")).toBe(
      "ci_unrefreshed"
    );
    expect(badge(container)?.textContent).toBe(
      "not refreshed by the registrar (last refreshed 5m ago)"
    );
  });

  it("says GitHub no longer lists a not_listed ci_offline registration", () => {
    const { container } = renderCard(
      baseGroup({
        coordHealth: {
          matched: true,
          device_id: "d-1",
          state: "ci_offline",
          ci_runner_status: "not_listed",
        },
      }),
      NOW
    );
    expect(badge(container)?.textContent).toBe(
      "CI offline: GitHub no longer lists this registration"
    );
  });
});

/**
 * The maintenance block — plan
 * `2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place` §D7. The
 * card lost its Drain / Undrain lever; it keeps the FACT (a badge) and a link
 * to the one page that changes it.
 */
describe("MachineCard — maintenance", () => {
  const HREF = "/admin/coord/machine-maintenance?machine=d-1";
  const renderWith = (maintenance: MachineMaintenanceView) =>
    render(
      <TooltipProvider>
        <MachineCard machine={baseGroup()} maintenance={maintenance} />
      </TooltipProvider>
    );

  it("shows the badge and links to the maintenance page", () => {
    const { container } = renderWith({
      badge: {
        state: "in_maintenance",
        label: "In maintenance until 18:00 · CI + agents",
        title: "kernel update — opened by jan",
      },
      href: HREF,
      linkedCiHosts: [{ host: "merytshost", registrations: 3, busy: 1 }],
    });
    const badge = container.querySelector(
      "[data-testid='machine-maintenance-badge']"
    );
    expect(badge?.textContent).toBe("In maintenance until 18:00 · CI + agents");
    expect(badge?.getAttribute("title")).toBe("kernel update — opened by jan");
    expect(
      container
        .querySelector("[data-testid='machine-maintenance-link']")
        ?.getAttribute("href")
    ).toBe(HREF);
    expect(
      container.querySelector("[data-testid='machine-maintenance-ci-hosts']")
        ?.textContent
    ).toBe("CI host merytshost: 3 registrations (1 busy)");
    // No lever on the card any more.
    expect(
      container.querySelector("button[data-testid^='device-drain']")
    ).toBeNull();
  });

  it("renders UNKNOWN — never a calm card — when the read failed", () => {
    const { container } = renderWith({
      badge: {
        state: "unknown",
        label: "maintenance UNKNOWN",
        title: "HTTP 404",
      },
      href: HREF,
      linkedCiHosts: null,
    });
    const badge = container.querySelector(
      "[data-testid='machine-maintenance-badge']"
    );
    expect(badge?.getAttribute("data-maintenance-state")).toBe("unknown");
    expect(
      container.querySelector("[data-testid='machine-maintenance-ci-hosts']")
    ).toBeNull();
  });

  it("names a machine with no declared CI host as exactly that", () => {
    const { container } = renderWith({
      badge: { state: "in_service" },
      href: HREF,
      linkedCiHosts: [],
    });
    expect(
      container.querySelector("[data-testid='machine-maintenance-badge']")
    ).toBeNull();
    expect(
      container.querySelector("[data-testid='machine-maintenance-ci-hosts']")
        ?.textContent
    ).toBe("No CI host linked to this machine.");
  });

  it("renders no maintenance block for a list built without the read", () => {
    const { container } = renderCard(baseGroup());
    expect(
      container.querySelector("[data-testid='machine-maintenance']")
    ).toBeNull();
  });
});

describe("MachineCard — per-lane sample freshness", () => {
  const card = (coordHealth: MachineGroup["coordHealth"]) =>
    renderCard(baseGroup({ coordHealth })).container;
  const badge = (c: HTMLElement) =>
    c.querySelector("[data-operations-lane-freshness]");

  it("names the stale lane and its instance", () => {
    const c = card({
      matched: true,
      device_id: "d-1",
      state: "stale",
      stale_lanes: [{ lane: "wsl", lane_instance: "Ubuntu", age_secs: 697 }],
      sample_stale_after_secs: 120,
    });
    const b = badge(c);
    expect(b?.getAttribute("data-operations-lane-freshness")).toBe("stale");
    expect(b?.getAttribute("data-operations-stale-lanes")).toBe("wsl/Ubuntu");
    expect(b?.textContent).toContain("wsl/Ubuntu");
  });

  it("renders a failed read (null) as UNKNOWN, never as none", () => {
    const b = badge(
      card({
        matched: true,
        device_id: "d-1",
        state: "healthy",
        stale_lanes: null,
      })
    );
    expect(b?.getAttribute("data-operations-lane-freshness")).toBe("unknown");
    expect(b?.textContent ?? "").toMatch(/unknown/i);
    expect(b?.hasAttribute("data-operations-stale-lanes")).toBe(false);
    // The badge carries its own reason, and a failed read says so.
    expect(b?.innerHTML ?? "").toMatch(/read failed/);
  });

  it("renders an absent field (older coord) as UNKNOWN too", () => {
    const b = badge(
      card({ matched: true, device_id: "d-1", state: "healthy" })
    );
    expect(b?.getAttribute("data-operations-lane-freshness")).toBe("unknown");
    expect(b?.innerHTML ?? "").toMatch(/predates/);
    expect(b?.innerHTML ?? "").not.toMatch(/read failed/);
  });

  it("adds no badge for a measured []", () => {
    const c = card({
      matched: true,
      device_id: "d-1",
      state: "healthy",
      stale_lanes: [],
      sample_stale_after_secs: 120,
    });
    expect(badge(c)).toBeNull();
  });

  it("adds no badge for an unmatched host, whose coord state already reads unknown", () => {
    expect(badge(card({ matched: false }))).toBeNull();
  });
});

describe("MachineCard — the runner database verdict (plan 2026-11-27-devops-runner-database-degraded-is-invisible-to-coord Phase 6)", () => {
  it("renders the database verdict UNKNOWN for a matched device whose coord row carries no runner_database block", () => {
    const { getByTestId } = renderCard(
      baseGroup({ coordHealth: { matched: true, device_id: "d-1" } })
    );
    expect(getByTestId("devops-runner-database")).toHaveAttribute(
      "data-runner-database-verdict",
      "unknown"
    );
  });
});
