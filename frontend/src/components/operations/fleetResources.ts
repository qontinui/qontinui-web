/**
 * Fleet resource telemetry — wire types and the PURE helpers the strip
 * renders from.
 *
 * Plan: `2026-08-02-fleet-resource-telemetry-and-ci-allocation` §C1/§C2/§C3.
 *
 * ## The one thing this module deliberately does NOT do
 *
 * It does **not** compute lane pressure, and it does **not** decide where a
 * lane turns red. Both arrive from coord: `pressure` from
 * `device_resource_samples::lane_pressure` (the same function §B1's CI ranker
 * reads), and `headroom` from the floor coord's admission actually enforces.
 * Both consumers must read ONE definition of **both** the number and that
 * grade. The plan's thesis went further, *"if the dashboard says a machine is
 * red, the dispatcher must already have stopped sending it work"*, and coord
 * does not do that: its dispatchers rank on the number and only prefer
 * (`ci_dispatch.rs`, "Resource headroom is a RANKING input, never a filter"), so
 * a red row means a guard on that machine refuses what reaches it.
 *
 * ## Why there is no threshold constant here any more
 *
 * §C1 first shipped with `SATURATED_AT = 0.85` / `WARN_AT = 0.6` decided in
 * TypeScript while coord's real admission behaviour was **byte floors**. The
 * ratio was shared; the verdict was not — so the strip could render amber
 * on a threshold no guard applied. Sharing the number without the threshold is
 * not sharing the decision.
 *
 * The floors cannot be re-expressed as a pressure threshold either: they are
 * on **different columns** (`commit_available` on host, `mem_available` on
 * wsl) from the ratio's divisors, so "a pressure threshold equivalent to a
 * 4 GiB mem-available floor" is a number nobody can compute without
 * fabricating one. So the server does not send a threshold — it sends the
 * **admission state** (`headroom`) derived from the floor applied to the
 * column that floor governs, plus the floor itself so an operator can see
 * why.
 *
 * **Pressure is the magnitude and the sparkline series. `headroom` is what
 * colours the row.** Two different questions — "how loaded is it?" and "will
 * it refuse work?" — that the constants above conflated into one arbitrary
 * band.
 *
 * Everything below is pure and unit-tested (`fleetResources.test.ts`) so the
 * §C3 honesty rules are assertable without a DOM.
 */

// ---------------------------------------------------------------------------
// Wire types — mirror coord's `device_resource_samples` serde shapes exactly
// ---------------------------------------------------------------------------

/**
 * Which instrument produced a ratio. Server-decided, per lane.
 *
 * `swap` and `commit` are the two MEMORY instruments and are the only two
 * `pressure` ever carries. `threads` is the SATURATION axis and rides the
 * row's `saturation` field instead — coord says so at its own definition
 * (`PressureBasis::Threads`: *"Never produced by `lane_pressure`"*). The two
 * are separate fields because one `basis` cannot describe a `max()` across two
 * instruments, which is exactly why coord refused to fold them.
 */
export type PressureBasis = "swap" | "commit" | "threads";

/**
 * A lane's normalized saturation in [0, 1], with the instrument that produced
 * it. Carried together because a `wsl` row's 0.31 and a `host` row's 0.31 are
 * different measurements — a lead column that silently means two things
 * across rows is the confidently-wrong dashboard this plan exists to end.
 */
export interface LanePressure {
  ratio: number;
  basis: PressureBasis;
}

export type Lane = "host" | "wsl" | "container";

/**
 * The column a floor is measured on.
 *
 * This is the whole reason a floor cannot be re-expressed as a pressure
 * threshold: the host lane's pressure divides `commit_*`, the wsl lane's
 * divides `swap_*`, and the wsl floor is on `mem_available` — a third column
 * that appears in neither ratio.
 */
export type FloorBasis = "commit_available" | "mem_available" | "disk_free";

/**
 * What the lane does at its floor. **Not interchangeable**, and coord keeps
 * them apart on purpose: a `reject` fails the job now, a `defer` makes it
 * late. An operator reading "this machine is refusing work" needs to know
 * which.
 */
export type FloorVerdict = "reject" | "defer";

/**
 * The axis a threshold lives on, because the two run in OPPOSITE directions
 * and the copy has to say so.
 *
 * * `bytes` — a byte floor. **Lower is worse**: the guard acts *below* it.
 * * `ratio` — a pressure ceiling. **Higher is worse**: the guard acts *at or
 *   above* it.
 *
 * Rendering a ratio threshold with the byte threshold's "below" would invert
 * the meaning for a reader, which is the same class of error as inverting it
 * in the code.
 */
export type ThresholdAxis = "bytes" | "ratio";

/**
 * The preposition each axis is crossed by. **The single source of the
 * direction word** — both describers key off this rather than spelling a
 * literal, so `axis` and `direction` cannot drift apart. (They could, while
 * each function hardcoded its own string.)
 */
export const AXIS_DIRECTION: Record<ThresholdAxis, string> = {
  bytes: "below",
  ratio: "at or above",
};

/**
 * A floor coord is actually enforcing for this lane, as reported per row.
 *
 * `source` distinguishes a tenant's configured value (§D1 policy) from the
 * built-in fallback. That matters operationally: "the box is below its floor"
 * has a different fix depending on whether somebody set that floor.
 */
export interface EffectiveFloor {
  basis: FloorBasis;
  bytes: number;
  source: "policy" | "default";
  /**
   * What happens at this floor — or `null` for a threshold **nothing
   * enforces**.
   *
   * `null` is real and shipped: `min_free_mem_bytes_wsl` is a §D1 control
   * that validates and versions with no consumer, so a tenant can set a
   * number coord will report and no guard will act on. It renders as "set,
   * not enforced" and inherits no verb — showing an operator a threshold as
   * though it acts is this task's own defect in miniature.
   */
  verdict: FloorVerdict | null;
  /**
   * The threshold of the **rejecting** enforcer on the same column, when one
   * exists.
   *
   * A column can have two enforcers with deliberately different numbers: the
   * host commit column is guarded by the supervisor at 5 GiB (**defer**) and
   * by the runner's `ci_node` at 4 GiB (**reject**). The rejecting one sits
   * LOWER on purpose, so the deferring guard trips first and a recoverable
   * wait never becomes a failed build. Showing only one of them tells an
   * operator the wrong story about why a machine is refusing work.
   *
   * `null` = no rejecting enforcer governs this column. Rendered as "no
   * reject threshold" — never as 0, and never by falling back to `bytes`.
   * Absent = a coord that predates the field, rendered as "not reported".
   */
  reject_bytes?: number | null;
  /** Provenance of `reject_bytes`, on the same terms as `source`. */
  reject_source?: "policy" | "default" | null;
}

/**
 * The quantity a ratio threshold is measured on.
 *
 * `swap_ratio` governs `pressure` on the Linux lanes. `thread_ratio` governs
 * the SATURATION axis and is present on EVERY lane — a task table is a task
 * table on Windows and Linux alike, and the 2026-08-27 incident was a
 * *container* exhausting the *host's* `kernel.threads-max`, so restricting it
 * to the Linux lanes would have left the arm that actually broke ungraded.
 */
export type PressureFloorBasis = "swap_ratio" | "thread_ratio";

/**
 * A threshold expressed as a **ratio on the same axis `pressure` already
 * carries** — not a byte floor.
 *
 * The `wsl` / `container` lanes turned out to have no byte floor at all:
 * `ci_node` reads free commit, and nothing in the fleet floors
 * `mem_available_bytes`. They are NOT unguarded, though — `ci_node` defers on
 * `swap_used / swap_total >= 0.5`. A WSL row at swap 0.6 rendering "no guard
 * acting" while `ci_node` defers is the exact inversion this surface
 * exists to remove, so the ratio guard is reported too.
 *
 * This is not the thing we refused to do. Projecting a *byte* floor onto a
 * *ratio* axis would need a conversion nobody can compute, and the number
 * would be fabricated. This threshold is natively a ratio on the exact
 * quantity `pressure` carries for those lanes — same axis, no conversion.
 *
 * **Direction is inverted from `EffectiveFloor`**: higher is worse.
 */
export interface EffectivePressureFloor {
  basis: PressureFloorBasis;
  ratio: number;
  source: "policy" | "default";
  /** `null` = reported but unenforced, exactly as on `EffectiveFloor`. */
  verdict: FloorVerdict | null;
  /** The rejecting enforcer on the same axis; `null` = there is none. */
  reject_ratio?: number | null;
  reject_source?: "policy" | "default" | null;
}

/**
 * The lane's admission state, **decided by the server against the floor it
 * enforces** — the field this whole surface colours from.
 *
 * `unknown` is a first-class value, not an error: a lane coord has no floor
 * opinion on (and any row from a coord that predates the sibling PR) is
 * unknown, and §C3's rule is that unknown renders like a stale or absent
 * sample — never green.
 */
export type Headroom = "ok" | "warn" | "breach" | "unknown";

/**
 * What each admission state MEANS to an operator, in words.
 *
 * `breach` and `warn` are materially different events, not two shades of one:
 * a breached lane **refuses** the work (the build fails now) while a warned
 * lane can make it **wait** for headroom (the build is late). Colour alone cannot carry
 * that, and §C3 requires the operator to see whether the lane defers or
 * rejects at its floor — so the strip says it.
 */
export const HEADROOM_MEANING: Record<Headroom, string> = {
  ok: "above every floor coord could evaluate — memory, disk and task saturation — so work is being accepted",
  warn: "at or below the deferring floor, or within the server's amber margin above it — work is waiting for headroom or about to, rather than failing",
  breach:
    "at or below the rejecting floor — a guard is refusing work right now, so builds fail here",
  unknown:
    "no admission verdict for this lane. Absence of signal is not health.",
};

const HEADROOM_VALUES = new Set<string>(["ok", "warn", "breach", "unknown"]);

/**
 * The axis whose reading SET a row's `headroom` — coord's `HeadroomBasis`.
 *
 * Coord reuses the spellings this module already carries rather than minting
 * a third vocabulary for the same axes: `FloorBasis`'s three byte columns, and
 * `PressureBasis`'s `swap` / `threads`. Only `other_volume` is new, because
 * nothing else names that case.
 */
export type HeadroomBasis =
  | "disk_free"
  | "other_volume"
  | "commit_available"
  | "mem_available"
  | "swap"
  | "threads";

/** coord's `HeadroomSource`: the reading that set `headroom`. */
export interface HeadroomSource {
  basis: HeadroomBasis;
  /**
   * The volume label. Present ONLY on `other_volume`, the one basis whose
   * remedy is not visible on the row; `null` on every other basis.
   */
  volume: string | null;
  /**
   * The byte reading that produced the grade, where the basis has one. `null`
   * on the two ratio bases (`swap`, `threads`) and on a byte column nobody
   * measured. Evidence only: comparing it to a constant here is the
   * client-side threshold this module exists not to hold.
   */
  free_bytes: number | null;
}

/** One `some|full` PSI pair: percent of wall time stalled, 10 s / 60 s averages. */
export interface PsiAvg {
  avg10?: number | null;
  avg60?: number | null;
}

/** `some` / `full` stall for one resource. Either half may be absent. */
export interface PsiResource {
  some?: PsiAvg | null;
  full?: PsiAvg | null;
}

/** PSI for the three resources coord carries. */
export interface PsiBlock {
  memory?: PsiResource | null;
  cpu?: PsiResource | null;
  io?: PsiResource | null;
}

/** coord's `psi` column: `{system, slices: {<slice>: PsiBlock}}`. */
export interface SlicePsi {
  system?: PsiBlock | null;
  slices?: Record<string, PsiBlock | null> | null;
}

/** One watched slice's memory reading. Every key is optional: absent = not measured. */
export interface CgroupSliceEntry {
  memory_current?: number | null;
  /** A byte count, or the string `"max"` (= no limit configured). */
  memory_high?: number | "max" | null;
  memory_max?: number | "max" | null;
  events?: {
    high?: number | null;
    max?: number | null;
    oom_kill?: number | null;
  } | null;
}

/**
 * coord's `cgroup_slices` column, keyed by slice name — plus keys that are NOT
 * slices: the runner adds `cpu_attribution` (the host's session / CI CPU split,
 * qontinui-runner `fleet/slice_telemetry/cpu.rs`) beside the slices, and a
 * per-slice `cpu` object inside each entry. Only `*.slice` keys are slices
 * (`isSliceKey`); the CPU keys belong to plan
 * `2026-11-05-one-free-resource-model-places-sessions-builds-and-ci` and are
 * not read here.
 */
export type CgroupSlices = Record<
  string,
  CgroupSliceEntry | Record<string, unknown> | null
>;

/** Newest sample for one `(device_id, lane, lane_instance)` anchor. */
export interface ResourceSampleRow {
  device_id: string;
  lane: string;
  /** null = the sole publisher for this lane (runner/supervisor case). */
  lane_instance: string | null;
  sampled_at: string;
  /** Seconds since `sampled_at`, computed by Postgres in the same statement. */
  age_secs: number;
  cpu_cores: number | null;
  load_1m: number | null;
  /**
   * CPU package temperature in degrees Celsius (plan
   * 2026-10-13-cpu-temperature-in-fleet-resource-telemetry). DISPLAY ONLY: it
   * feeds no pressure, saturation or headroom figure.
   *
   * `null` = **not measured** (no reading reported: sensor absent, a Windows
   * host in v1, or a publisher that predates the field), never zero. Optional on the wire because a coord
   * that predates the column sends no such key at all.
   */
  cpu_temp_c?: number | null;
  /**
   * CPU busy over the publisher's sample interval, permille (0..=1000).
   * `null` = not measured and an absent key = a coord that predates the field;
   * both are UNKNOWN. 0 is a real reading, an idle machine. Only the runner's
   * `host` lane measures it. Read through {@link cpuBusyReading}.
   */
  cpu_busy_permille?: number | null;
  /**
   * Per watched cgroup slice (`ci-runners.slice`, `agent-builds.slice`,
   * `qontinui-runner.slice`): `memory_current`, `memory_high`, `memory_max`
   * (a number or the string `"max"`) and the monotonic `events`
   * `high` / `max` / `oom_kill` counters (coord
   * `device_resource_slice_telemetry`, plan
   * `2026-10-19-ci-nodes-run-the-tauri-runner-always-on-as-ci-node-role`
   * Phase 0b). A slice absent on the machine is absent from the map, and a
   * key the publisher could not measure is absent, never `0`.
   *
   * `null` / absent key = **unmeasured** (older publisher, or a coord that
   * predates the column), never zero. A map that names no slice (empty, or
   * holding only the non-slice `cpu_attribution`) beside `slice_source:
   * "linux_cgroup_v2"` is a measurement, not an absence: the tree was read
   * and none of the watched slices exists (qontinui-runner
   * `fleet/slice_telemetry.rs` `collect_from`). Read through
   * `sliceTelemetryReading`, not directly.
   */
  cgroup_slices?: CgroupSlices | null;
  /**
   * Pressure-stall percentages (0-100): `system` and per-slice
   * `memory|cpu|io` × `some|full` × `avg10|avg60`. Same null rules as
   * `cgroup_slices`.
   */
  psi?: SlicePsi | null;
  /**
   * `"linux_cgroup_v2"` | `"not_supported"` (free text on the wire, so typed
   * `string`). `not_supported` is what makes a NULL `cgroup_slices` beside it
   * mean *not applicable on this OS* rather than *unread*; NULL is an older
   * publisher.
   */
  slice_source?: string | null;
  mem_total_bytes: number | null;
  mem_available_bytes: number | null;
  commit_total_bytes: number | null;
  commit_available_bytes: number | null;
  swap_total_bytes: number | null;
  swap_used_bytes: number | null;
  disk_total_bytes: number | null;
  disk_free_bytes: number | null;
  disk_mount: string | null;
  build_slots_total: number | null;
  build_slots_busy: number | null;
  build_queue_depth: number | null;
  ci_jobs_running: number | null;
  /**
   * Raw saturation counts, carried so the row can print the MAGNITUDE
   * ("190,840 / 192,146") the ratio alone cannot convey.
   *
   * `null` until the device's runner is next rebuilt — **unmeasured, never
   * zero**. Optional on the wire because a coord that predates the saturation
   * axis sends no such key at all, and "the publisher has no probe" and "coord
   * never mentioned it" are different facts (`classifySaturation`).
   */
  threads_max?: number | null;
  threads_used?: number | null;
  /** A cgroup (`pids.max`) or Windows job-object ceiling, where one binds. */
  pids_max?: number | null;
  pids_used?: number | null;
  /**
   * WHICH instrument produced the counts — `"cgroup"` | `"proc"` |
   * `"job_object"`, or null.
   *
   * Not bookkeeping. Coord's own words: `"cgroup"` counts **tasks (threads)**
   * and `"proc"` counts **thread-group leaders**, and they are different
   * quantities — so a publisher whose cgroup probe fails and falls back to
   * `/proc` emits a number that can differ from the previous tick by an order
   * of magnitude with nothing else in the row saying so.
   */
  saturation_source?: string | null;
  /**
   * OS thread count of the **publishing process** (the runner) — process
   * scoped, not the lane-wide kernel figure. The direct proxy for how close
   * that process is to exhausting tokio's blocking-thread pool (default
   * ceiling 512), which is the resource that wedged the primary runner on
   * 2026-08-29 at 540 threads while every memory, commit and disk figure on
   * this row read healthy *and accurate*.
   *
   * Optional on the wire, like `floor`/`headroom`: absent from any coord that
   * predates alembic `lasac_01`, and from any device whose runner build
   * predates the publisher. **Absent and `null` both mean UNKNOWN and render
   * as an em dash — never `0`**, which on this axis does not under-report but
   * inverts: a live process cannot have zero threads, and zero reads as
   * maximally idle on the one column built to catch a saturated one.
   */
  thread_count?: number | null;
  /**
   * Live terminal sessions on the device at sample time — the EXPLANATORY
   * half carried beside `thread_count`, never a trip condition of its own. A
   * machine can carry N sessions comfortably or N sessions each leaking a
   * stuck spawn; only the thread count separates those, and only the pair
   * answers "was this a lot of work, or a leak?".
   *
   * Same absence rule as `thread_count`: `null`/absent is UNKNOWN, never `0`.
   */
  active_terminal_sessions?: number | null;
  /**
   * SERVER-computed grade of `thread_count` against `thread_ceiling` — the
   * graded twin of the raw count, and the only honest way to colour it.
   *
   * Deliberately its OWN field and deliberately NOT folded into `headroom`.
   * `headroom` means "a guard is acting on this" — `HEADROOM_MEANING.breach`
   * tells the operator work is being refused and builds fail here. Nothing
   * enforces the thread ceiling on the coord side: this axis is observability,
   * and the throttle that acts on it is runner-local and invisible from here.
   * Folding it in would have announced a refusal that is not happening, which
   * is the §C3 disagreement in mirror form — so the grade travels beside
   * `headroom`, never inside it.
   *
   * Absent from any coord that predates it, and absent is UNKNOWN, never `ok`.
   */
  thread_headroom?: Headroom | null;
  // -------------------------------------------------------------------------
  // The socket census — plan
  // `2026-08-31-devops-runner-9876-accept-path-starved-by-close-wait-sockets`,
  // stored by alembic revision `fleet_res_tel_05_socket_census`.
  //
  // REPORTING ONLY, and that is a constraint rather than a stage. Unlike
  // `pressure` and `saturation`, this lane carries NO server-computed ratio,
  // NO floor and NO verdict, and it must never gate dispatch or fold into
  // `headroom` — so there is deliberately no `classifySocketCensus` helper and
  // no strip column beside the Saturation cell. Adding one would be inventing
  // a threshold in TypeScript, which is the §C1 defect this module's header
  // exists to forbid.
  //
  // Optional on the wire for the same reason as the saturation counts: a coord
  // that predates the census sends no such key at all, and "the publisher has
  // no probe" and "coord never mentioned it" are different facts. Until both
  // the coord reader and the runner publisher ship, every one of these is
  // `undefined` on every row.
  // -------------------------------------------------------------------------
  /**
   * The listener port the socket census on this row was taken on — `9876`
   * (primary runner), `9877` / `9878` (secondaries).
   *
   * Every `sock_*` count below is scoped to THIS port and means nothing
   * without it, which is why it is a field rather than a constant: this fleet
   * runs several runners per box, and the whole 2026-08-31 diagnosis was that
   * ONE listener was starved while its two neighbours accepted normally.
   *
   * `null` with non-null counts is malformed — counts with no subject — and a
   * reader must treat that combination as unmeasured rather than guess a port.
   */
  sock_probe_port?: number | null;
  /**
   * `CLOSE_WAIT` sockets whose **local** port is `sock_probe_port` — so
   * SERVER-side: the listener's own process owns the descriptor and never
   * dropped it after the peer sent FIN.
   *
   * This is the starvation signal, and it read **148** on the runner's `:9876`
   * on 2026-08-31 against a known-zero baseline while `:9875` and `:3001` on
   * the same host connected normally.
   *
   * **`null` is unknown, never zero — and here a zero is a real reading.** A
   * measured `0` is the healthy baseline the incident's growth figure was
   * taken against; `null` means no probe ran (no `ss`, no `netstat`, or a
   * publisher predating the census). Rendering `null` as `0` would paint every
   * un-probed machine with the exact all-clear this dimension exists to
   * disprove.
   */
  sock_close_wait_local?: number | null;
  /**
   * `CLOSE_WAIT` sockets whose **remote** port is `sock_probe_port` — so
   * CLIENT-side: some probe process on the same box owns the descriptor, not
   * the listener.
   *
   * Split from `sock_close_wait_local` rather than summed with it because the
   * two indict different processes while a single total reads identically for
   * both — a client-side leak does not starve the listener's accept path at
   * all. The split is what makes a loopback census legible, since a probe
   * running on the listener's own host sees BOTH ends of every `127.0.0.1`
   * connection. **Never add this into the `*_local` figures.**
   */
  sock_close_wait_remote?: number | null;
  /**
   * `ESTABLISHED` sockets whose local port is `sock_probe_port`. A control,
   * not a symptom: the denominator that makes a raw `CLOSE_WAIT` count a
   * statement about the LISTENER rather than about traffic volume.
   */
  sock_established_local?: number | null;
  /**
   * `TIME_WAIT` sockets whose local port is `sock_probe_port`. The second
   * control: `TIME_WAIT` is the normal terminal state of a connection the
   * server closed, so a high `CLOSE_WAIT` beside a near-zero `TIME_WAIT` is
   * the 2026-08-31 signature, while a high `CLOSE_WAIT` beside a high
   * `TIME_WAIT` is ordinary churn.
   */
  sock_time_wait_local?: number | null;
  /**
   * WHICH instrument produced the counts — `"ss"` | `"netstat"` |
   * `"unavailable"`, or null.
   *
   * The same class of field as `saturation_source`, for the same reason: `ss`
   * reads the kernel's sockets over netlink `sock_diag` while Windows
   * `netstat` is a different implementation with different truncation
   * behaviour under load, so a publisher that falls back emits numbers on a
   * different footing with nothing else in the row saying so.
   *
   * `"unavailable"` is a MEASUREMENT and not an absence — the publisher ran
   * and neither instrument was reachable — so a row may carry it with all four
   * counts null, and that is strictly more informative than a row that says
   * nothing at all.
   */
  sock_source?: string | null;
  source: string;
  /** SERVER-computed. `null` = the lane has no pressure opinion. */
  pressure: LanePressure | null;
  /**
   * **SERVER-computed**: this lane's OWN swap ratio, `swap_used / swap_total`
   * (coord's `device_resource_samples::served_swap_ratio`). Coord serves a
   * number only where the lane HAS a gradable swap axis (`swap_axis_graded`),
   * the predicate its verdict uses too. It does not wait for a configured swap
   * threshold, so a figure may print on a lane no floor is grading. The strip
   * derives no swap ratio of its own from `swap_*_bytes`.
   *
   * It matters on the `host` lane, whose lead `pressure` is commit on every OS
   * because coord never RANKS a host on swap. A Linux host's swap device is an
   * instrument independent of commit, and on 2026-11-09 one sat at swap 0.9999
   * while this strip showed it only as commit 0.815.
   *
   * `null` = coord has no swap ratio for this lane, rendered as NO swap figure
   * (never 0). That covers a Windows `host`: its publishers omit `swap_*`
   * because swap there is derived from the same commit counters, which would
   * be one instrument printed twice. It also covers a swapless box and a lane
   * whose reading is missing (`swap_total` published, `swap_used` absent). On a
   * Linux `host` that last case grades the swap axis `unknown` while this field
   * reads the same `null` as Windows; the wire does not yet separate them, so
   * `null` is never evidence that swap is healthy. Absent = a coord that predates the field,
   * rendered "swap not reported". See `swapReading`.
   */
  swap_ratio?: number | null;
  /**
   * The memory floor this lane is admitted against. Optional on the wire:
   * absent from any coord that predates the §C3 floor-bands PR, and the
   * absence is rendered as `unknown`, never as "no floor".
   */
  floor?: EffectiveFloor | null;
  /** The disk floor. Split from `floor` because memory frees and disk does not. */
  disk_floor?: EffectiveFloor | null;
  /**
   * The lane's threshold on the PRESSURE axis, when a guard reads that axis.
   *
   * Populated on the Linux lanes (`ci_node`'s swap-ratio defer) and `null` on
   * the Windows `host` lane, whose guards are all byte-based and already
   * covered by `floor` — currently the reverse of `floor`, which is null on
   * the Linux lanes. Both being null is possible and means genuinely
   * unguarded on both axes, which is NOT the same as unmeasured.
   */
  pressure_floor?: EffectivePressureFloor | null;
  /**
   * **SERVER-computed** — the THIRD axis, and the one instrumentally
   * independent of memory. `threads_used / threads_max`, falling back to the
   * `pids_*` pair where a cgroup or job-object ceiling is the binding one.
   *
   * Sibling to `pressure`, never folded into it. `null` = no saturation
   * opinion (absent or non-positive ceiling, absent count, a lane coord does
   * not rank) and renders as **unknown, never healthy**.
   *
   * On 2026-08-27 this read 0.993 while every memory instrument on the same
   * machine read ≤ 21%. That independence is the whole justification for the
   * axis: a metric that co-varies with an existing one adds no coverage.
   */
  saturation?: LanePressure | null;
  /**
   * The lane's effective SATURATION threshold. Present on every lane, with a
   * REAL verdict — coord's dispatch ranking reads this axis, so a machine at
   * or above it is ranked last and the dispatch re-homed.
   *
   * **The number lives here and nowhere else.** This module holds no
   * saturation threshold of its own; putting coord's 0.80 in TypeScript is
   * §C1's exact defect (a correctly-shared ratio with an unshared threshold,
   * where the strip disagreed with the dispatcher anyway) one axis over.
   */
  saturation_floor?: EffectivePressureFloor | null;
  /**
   * SERVER-decided admission state — worst-of across ALL THREE axes. The
   * row's colour comes from THIS, not from `pressure` and not from
   * `saturation` — see the module header.
   */
  headroom?: Headroom | null;
  /**
   * **SERVER-computed**: WHICH reading set `headroom`. `null` when the row
   * grades `ok`, which coord defines as "nothing set a worst grade", never as
   * health-by-absence. Absent = a coord that predates the field.
   *
   * Evidence, never an input: the strip names it beside the verdict ("set by
   * swap") and does not re-derive it. See `headroomSetBy`.
   */
  headroom_source?: HeadroomSource | null;
  /**
   * The host lane's top commit consumers (plan
   * `2026-11-05-devops-a-host-commit-climb-to-99-7-percent-names-no-consumer-and-reads-ok-two-minutes-out`
   * D1/D2, alembic `topcons_01`). Host-lane `latest` rows only.
   *
   * `null` = the publisher predates the field or its read failed; absent = a
   * coord that predates it. **Both are UNKNOWN, never "no consumers"** — a
   * blank here would read as "nothing is holding commit".
   */
  top_consumers?: TopConsumers | null;
  /**
   * SERVER-computed seconds until free commit reaches this row's served
   * `floor.bytes` (plan D3). coord fits a least-squares slope over its RAW
   * trailing 300 s of samples AND confirms it over the trailing 600 s window:
   * both must be covered and falling, and the LATER of the two projections is
   * served. Observed and alerted on; it never ranks or filters dispatch, so it
   * is never folded into `headroom`.
   *
   * Set only when `commit_floor_eta_state` is `falling`; `null` otherwise —
   * including for a stale lane, whose newest sample would anchor an ETA in the
   * past. What a `null` MEANS is `commit_floor_eta_state`'s job, never this
   * field's: a blank reads as "safe".
   */
  commit_floor_eta_secs?: number | null;
  /**
   * What `commit_floor_eta_secs` (or its `null`) means, so "not falling" and
   * "could not tell" are never the same `null`. `null` (both fields) is coord's
   * reading for a lane with no commit floor to project onto; absent = a coord
   * that predates the state. `sparse` / `stale` / `degraded`, `null` and
   * absent all render UNKNOWN; see `commitEtaReading`.
   */
  commit_floor_eta_state?: CommitFloorEtaState | null;
}

/** coord's `commit_floor_eta_state` vocabulary (plan D3). */
export type CommitFloorEtaState =
  /** Falling in both windows, above the floor: the ETA is set. */
  | "falling"
  /** Covered, and free commit is not falling. */
  | "not_falling"
  /** Covered, and already at or below the floor — nothing left to project. */
  | "at_or_below_floor"
  /** Too few points, too little coverage or span: UNKNOWN. */
  | "sparse"
  /** The newest sample is older than the tenant's stale window: UNKNOWN. */
  | "stale"
  /** coord could not read the raw window: UNKNOWN. */
  | "degraded";

/** One process on a host lane's top-commit-consumer list (plan D1). */
export interface TopConsumerEntry {
  pid: number;
  /** Image name only. Command lines carry secrets and are never published. */
  name: string;
  /** Per-process commit charge (Windows `PrivateUsage`; Linux `RssAnon + VmSwap`). */
  private_bytes: number;
  /** Lets a reader tell a reused pid apart. */
  started_at: string | null;
}

/**
 * The host lane's top-commit-consumer reading, with the completeness counts
 * that keep a top-5 which MISSED the real consumer from reading the same as
 * one that named it.
 */
export interface TopConsumers {
  /** At most 5, by `private_bytes` descending. */
  entries: TopConsumerEntry[];
  /** Processes enumerated. */
  scanned: number;
  /** Processes whose memory counters could not be read (`OpenProcess` refused). */
  unreadable: number;
  /** Sum of private bytes over every READABLE process. */
  attributed_private_bytes: number;
}

export interface HistoryPoint {
  sampled_at: string;
  /** The server's pressure ratio at this instant; null = no opinion. */
  pressure: number | null;
  /**
   * **SERVER-computed**: coord's `served_swap_ratio` at this instant. It is
   * the same function, and the same `null` cases, as the latest row's
   * `ResourceSampleRow.swap_ratio` (a Windows host, a swapless box, a missing
   * reading).
   *
   * It is here so a Linux host's swap TRAJECTORY can be drawn. `pressure`
   * cannot carry it: on every host `pressure` is the commit basis
   * (`MemAvailable / MemTotal` on Linux), never swap. On 2026-11-09 nilan
   * climbed to swap 0.9999 while the only line on its sparkline read commit
   * 0.815.
   *
   * `null` and absent (a coord that predates the field) both draw NO swap
   * point, never a 0. See `historySwapRatio`.
   */
  swap_ratio?: number | null;
  disk_free_bytes: number | null;
  disk_total_bytes: number | null;
  build_slots_busy: number | null;
  build_slots_total: number | null;
  ci_jobs_running: number | null;
}

export interface HistorySeries {
  device_id: string;
  lane: string;
  lane_instance: string | null;
  /** Carried on the SERIES: a lane property, not a per-point one. */
  pressure_basis: PressureBasis | null;
  points: HistoryPoint[];
}

export interface ResourceSamplesResponse {
  latest?: ResourceSampleRow[];
  count?: number;
  history?: HistorySeries[];
  /** EFFECTIVE window after coord's clamp — not necessarily what we asked. */
  window_secs?: number;
  latest_lookback_secs?: number;
  history_points_per_anchor?: number;
  /** The whole-response row cap was hit, so some series is short. */
  history_truncated?: boolean;
  /** The sibling alembic migration has not reached coord's DB yet. */
  schema_pending?: boolean;
  /**
   * The multiplier coord grades the amber band with: a lane is `warn` from
   * `margin x` the deferring floor downwards. **Read, never assumed** — a
   * hardcoded 1.5 here would be the client-side constant this whole change
   * deletes, wearing a different hat. Absent = not reported, and the strip
   * says so rather than naming a number coord did not send.
   */
  headroom_warn_margin?: number;
}

// ---------------------------------------------------------------------------
// The anchor
// ---------------------------------------------------------------------------

/**
 * `(device_id, lane, COALESCE(lane_instance, ''))` — the migration's index
 * expression, and coord's `ANCHOR_SQL`, spelled in TypeScript.
 *
 * `lane_instance` is null for the COMMON case (every runner and supervisor
 * sample), so anything that keys on the raw nullable value joins `latest` to
 * `history` for the CI publishers only and silently drops everything else.
 */
export function anchorKey(
  deviceId: string,
  lane: string,
  laneInstance: string | null | undefined
): string {
  return `${deviceId}|${lane}|${laneInstance ?? ""}`;
}

export function rowAnchor(row: {
  device_id: string;
  lane: string;
  lane_instance: string | null;
}): string {
  return anchorKey(row.device_id, row.lane, row.lane_instance);
}

// ---------------------------------------------------------------------------
// Freshness — §C3: "a stale sample must render as stale, not as its last value"
// ---------------------------------------------------------------------------

/**
 * A sample older than this is STALE. Four times the runner's 30 s publish
 * cadence, so three consecutive missed ticks are needed to trip it — long
 * enough not to flicker, short enough that the 2026-08-02 misdiagnosis
 * (trusting a number that had stopped being true) would have shown up.
 */
export const STALE_AFTER_SECS = 120;

/**
 * A sample this old is not worth showing a value for at all — beyond coord's
 * own 6 h `LATEST_LOOKBACK_FLOOR_SECS` the row would not be returned anyway,
 * and well before that "last known" stops being a useful anchor.
 */
export const EXPIRED_AFTER_SECS = 21_600;

export type Freshness =
  /** Sample within `STALE_AFTER_SECS` — the value is current. */
  | "fresh"
  /** Sample exists but has stopped being true. Value shown, demoted. */
  | "stale"
  /**
   * No sample at all (or one so old it carries no information). §C3: this
   * renders as UNKNOWN, never as healthy — absence of signal is not health.
   */
  | "unknown";

/**
 * A row's TRUE age now: what the server measured, plus how long ago we heard
 * it.
 *
 * `age_secs` is computed by Postgres at query time and then frozen inside the
 * payload. If the proxy starts failing, the last good payload keeps saying
 * `age_secs: 15` forever — so every row would stay green through an outage of
 * any length. That is *literally* the failure §C3 was written after: trusting
 * a number that had stopped being true.
 *
 * `sinceFetchSecs` is wall-clock elapsed since the payload arrived, so a fleet
 * whose telemetry has gone dark crosses the stale threshold on its own,
 * whether the silence is coord's, the publisher's, or this proxy's. The
 * server timestamp still does the work — the browser clock only measures an
 * *interval*, never an absolute time, so no clock skew is reintroduced.
 */
export function effectiveAgeSecs(
  row: Pick<ResourceSampleRow, "age_secs"> | null | undefined,
  sinceFetchSecs = 0
): number | null {
  if (!row || !Number.isFinite(row.age_secs)) return null;
  const elapsed = Number.isFinite(sinceFetchSecs)
    ? Math.max(0, sinceFetchSecs)
    : 0;
  return row.age_secs + elapsed;
}

export function classifyFreshness(
  row: Pick<ResourceSampleRow, "age_secs"> | null | undefined,
  sinceFetchSecs = 0
): Freshness {
  const age = effectiveAgeSecs(row, sinceFetchSecs);
  if (age == null) return "unknown";
  if (age > EXPIRED_AFTER_SECS) return "unknown";
  if (age > STALE_AFTER_SECS) return "stale";
  return "fresh";
}

// ---------------------------------------------------------------------------
// Pressure presentation — label it, tone it, NEVER recompute it
// ---------------------------------------------------------------------------

/** Short column label for the instrument a row's ratio came from. */
export function pressureLabel(basis: PressureBasis): string {
  if (basis === "swap") return "swap used";
  if (basis === "threads") return "tasks used";
  return "commit used";
}

/**
 * The lead sparkline line's tooltip name ("commit used"), or `undefined` for a
 * basis this build does not know, so the sparkline keeps its neutral default.
 *
 * It is separate from `pressureLabel`, which falls through to "commit used"
 * for any basis it does not recognise. Under a newer coord, that fallthrough
 * would give a line coord measured on something else a confident wrong name.
 * Both pages that draw the sparkline use this function.
 */
export function pressureLineName(basis: unknown): string | undefined {
  return basis === "commit" || basis === "swap" || basis === "threads"
    ? pressureLabel(basis)
    : undefined;
}

/**
 * The formula, spelled out. §C1 requires the row to say WHICH metric it is
 * showing: the lead column means `swap_used/swap_total` on `wsl`/`container`
 * and `1 − commit_available/commit_total` on `host`, and a strip that hides
 * that is a new version of the dashboard this plan exists to end.
 *
 * The saturation axis needs it for a further reason coord states outright: a
 * `threads` ratio and a `pids` ratio are DIFFERENT QUANTITIES (tasks vs
 * thread-group leaders), so the row has to say which pair it divided.
 */
export function pressureFormula(basis: PressureBasis): string {
  if (basis === "swap") return "swap_used / swap_total";
  if (basis === "threads") {
    return "threads_used / threads_max (or pids_used / pids_max)";
  }
  return "1 − commit_available / commit_total";
}

// ---------------------------------------------------------------------------
// A lane's own swap device — coord's served `swap_ratio`, never a lane rule
// ---------------------------------------------------------------------------

/**
 * What a row can say about its OWN swap device. Four states with four causes,
 * the same split `headroomReport` and `describeFloor` make:
 *
 * * `value` — coord served a ratio in [0, 1]: the lane has a swap axis and
 *   this is its reading.
 * * `none` — coord served `null` and has no swap ratio for this lane. On a
 *   `host` row that is the Windows contract, a swapless box, or (rarely) a
 *   Linux host that published `swap_total` without `swap_used`. On Windows,
 *   sysinfo derives swap algebraically from the same commit counters
 *   (`swap_total − swap_used ≡ commit_available − phys_available`), so a swap
 *   figure beside the commit figure would read as corroboration from two
 *   instruments when it is one instrument printed twice. NO swap figure, and
 *   never a zero.
 * * `unreported` — the key is absent, from a coord that predates it. Renders
 *   "swap not reported": never 0, and never a silent blank.
 * * `unreadable` — present, but not a ratio this build can read (a coord newer
 *   than this page). Neither "no swap" nor "not reported".
 *
 * This replaced `laneShowsSwap`, which decided "may this lane show swap?" from
 * the lane NAME. That rule was written for Windows hosts and applied to every
 * host, so it hid a Linux host's real, independent swap device. On 2026-11-09
 * a Linux host at swap 0.9999 read here only as commit 0.815. Coord now answers
 * the question with the predicate it grades the axis by (`swap_axis_graded`),
 * so one rule decides the grade and the display.
 */
export type SwapReading =
  | { kind: "value"; ratio: number }
  | { kind: "none" }
  | { kind: "unreported" }
  | { kind: "unreadable" };

export function swapReading(
  row: Pick<ResourceSampleRow, "swap_ratio"> | null | undefined
): SwapReading {
  if (!row || row.swap_ratio === undefined) return { kind: "unreported" };
  const ratio: unknown = row.swap_ratio;
  if (ratio === null) return { kind: "none" };
  // coord clamps into [0, 1]; anything else is a value this build cannot
  // read, never a figure to print.
  if (
    typeof ratio === "number" &&
    Number.isFinite(ratio) &&
    ratio >= 0 &&
    ratio <= 1
  ) {
    return { kind: "value", ratio };
  }
  return { kind: "unreadable" };
}

/**
 * Whether swap is one of the axes this row's figures carry. It decides
 * whether a swap THRESHOLD is on the row's own axis, and whether a missing one
 * counts as a reporting gap.
 *
 * * `wsl` / `container`: always. Swap IS their pressure axis (coord's
 *   `lane_pressure` ranks them on it), so the lead figure is the swap figure,
 *   and a missing reading there is a real gap that coord grades `unknown`.
 * * `host`: only when coord serves a measured `swap_ratio`, which the strip
 *   prints beside the commit figure. Coord ranks a host on commit on every OS,
 *   so this is the only way a swap figure reaches a host row.
 *
 * The lane test left here is about which axis a lane is RANKED on, and that
 * is coord's contract. Whether a host HAS a swap figure is the served field's
 * decision alone.
 */
export function rowShowsSwapAxis(
  row: Pick<ResourceSampleRow, "lane" | "swap_ratio"> | null | undefined
): boolean {
  if (!row) return false;
  return row.lane !== "host" || swapReading(row).kind === "value";
}

/**
 * One history point's swap ratio as a value to PLOT, or `null` for no point.
 *
 * Only `swapReading`'s `value` state plots. `none` (coord served `null`),
 * `unreported` (the key is absent: a coord older than the history field) and
 * `unreadable` all give `null`, which the sparkline draws as a gap. None of
 * them may become a 0: a 0 would draw a swap device nobody measured as an idle
 * one.
 */
export function historySwapRatio(
  point: Pick<HistoryPoint, "swap_ratio"> | null | undefined
): number | null {
  const r = swapReading(point);
  return r.kind === "value" ? r.ratio : null;
}

/**
 * A sparkline point: the lead `pressure` line and the second `swap` line.
 * It matches `PressureSparkline`'s `PressurePoint` structurally.
 */
export interface SparklinePoint {
  sampled_at: string;
  pressure: number | null;
  /** `null` = no swap point at this instant. */
  swap: number | null;
}

/**
 * The points a lane's sparkline draws. The second line is the served swap
 * ratio, and only on a `host` lane:
 *
 * * `host`: `pressure` is the commit basis on every OS. On a Linux host the
 *   swap device is a second, independent instrument, so it gets its own line.
 *   A Windows host is served `swap_ratio: null` on every point and gets none,
 *   because its swap is derived from the commit counters, so a swap line would
 *   show the same instrument twice.
 * * `wsl` / `container`: no second line. Their `pressure` already IS swap
 *   (coord ranks them on it), so a swap line would duplicate the lead line.
 *
 * This is the same rule `rowShowsSwapAxis` applies to the row's figures, but
 * per point.
 */
export function sparklinePoints(
  series:
    | (Pick<HistorySeries, "lane"> & {
        points: readonly Pick<
          HistoryPoint,
          "sampled_at" | "pressure" | "swap_ratio"
        >[];
      })
    | null
    | undefined
): SparklinePoint[] | undefined {
  if (!series) return undefined;
  const isHost = series.lane === "host";
  // `?? []`: coord always serializes `points`, but one malformed series must
  // not throw inside the strip's memo and take every machine's row with it.
  return (series.points ?? []).map((p) => ({
    sampled_at: p.sampled_at,
    pressure: p.pressure,
    swap: isHost ? historySwapRatio(p) : null,
  }));
}

/**
 * Whether the lead column has a magnitude worth printing at all.
 *
 * Deliberately NOT a colour: the magnitude question ("how loaded is it?") and
 * the admission question ("will it refuse work?") were conflated by the
 * constants this replaces. `pressure` answers the first and is rendered in
 * neutral type; `headroom` answers the second and is what carries tone.
 */
export function hasPressureValue(
  freshness: Freshness,
  pressure: LanePressure | null | undefined
): pressure is LanePressure {
  return (
    freshness !== "unknown" && !!pressure && Number.isFinite(pressure.ratio)
  );
}

// ---------------------------------------------------------------------------
// Saturation — the THIRD axis, and the one the 2026-08-27 incident was on
// ---------------------------------------------------------------------------
//
// Plan `2026-08-27-fleet-telemetry-has-no-saturation-dimension-but-memory`,
// Phase 5. On that date the operator box sat at 190,840 / 192,146 kernel tasks
// — 99.3% — and no process in the WSL VM could `fork()`. Every reading this
// surface showed was ACCURATE and every one was about MEMORY: 73.3 GB of
// 125.6 GB free commit on the host lane, `vmmemWSL` at ~21% of its ceiling.
// The fleet had a dimension it could saturate while every gauge read healthy.
//
// Everything below is presentation. The ratio is coord's (`lane_saturation`),
// the threshold is coord's (`saturation_floor`), and the verdict is coord's
// (`headroom`, now worst-of over three axes). **This module still holds no
// threshold constant of its own** — that is the §C1 defect, and adding one for
// the new axis would reintroduce it exactly.

/**
 * What a row can say about the saturation axis. FOUR states, because they have
 * four causes and only one of them is a measurement.
 *
 * * `measured` — coord sent a ratio.
 * * `gap` — the publisher measured SOMETHING (a ceiling, or a count) but coord
 *   could not form a ratio. A REAL gap: a ceiling with a missing count is a
 *   probe that failed, and coord grades it `unknown` rather than skipping it.
 * * `unmeasured` — coord reported the fields and every one is null: a
 *   publisher that predates the saturation probe entirely. **Every machine in
 *   the fleet is such a publisher until its runner is next rebuilt**, and no
 *   running runner may be restarted to hurry that. This is the expected state
 *   of the whole fleet during the activation window.
 * * `unreported` — the row carries no saturation keys at all: a coord that
 *   predates the axis.
 *
 * All four that are not `measured` render **unknown, and never green**. The
 * split only picks the wording, exactly as `headroomReport` does one field
 * over — but the wording is what tells an operator whether to rebuild a
 * runner, chase a failing probe, or upgrade coord.
 */
export type SaturationReport = "measured" | "gap" | "unmeasured" | "unreported";

/** The wire fields that carry a raw saturation count or ceiling. */
const SATURATION_COUNT_KEYS = [
  "threads_used",
  "threads_max",
  "pids_used",
  "pids_max",
] as const;

type SaturationCarrier = Partial<
  Pick<
    ResourceSampleRow,
    | "saturation"
    | "threads_used"
    | "threads_max"
    | "pids_used"
    | "pids_max"
    | "saturation_source"
  >
>;

/**
 * Whether coord actually formed a saturation ratio for this row.
 *
 * Mirrors `hasPressureValue`: a non-finite ratio is also "no magnitude", and
 * it would otherwise print as `NaN%`.
 */
export function hasSaturationValue(
  saturation: LanePressure | null | undefined
): saturation is LanePressure {
  return !!saturation && Number.isFinite(saturation.ratio);
}

export function classifySaturation(
  row: SaturationCarrier | null | undefined
): SaturationReport {
  if (!row) return "unreported";
  if (hasSaturationValue(row.saturation)) return "measured";
  const counts = SATURATION_COUNT_KEYS.map((k) => row[k]);
  if (row.saturation === undefined && counts.every((v) => v === undefined)) {
    return "unreported";
  }
  // Null-but-present on every instrument: nothing to measure yet, as opposed
  // to a measurement that failed. Coord draws the same distinction server-side
  // (`SaturationInputs::is_unmeasured`) and uses it to skip GRADING the axis,
  // so that a fleet-wide activation window does not destroy every row's
  // memory and disk verdicts.
  if (counts.every((v) => v == null)) return "unmeasured";
  return "gap";
}

/**
 * Which `used / max` pair coord divided, resolved the SAME way coord resolves
 * it — threads first, `pids` only as the fallback.
 *
 * Spelled to match `lane_saturation`'s `.or_else` rather than "whichever is
 * populated": printing the pids pair beside a ratio computed from threads
 * would caption the number with counts it did not come from, and coord is
 * explicit that the two are different quantities.
 */
export function saturationCounts(row: SaturationCarrier | null | undefined): {
  used: number;
  max: number;
  kind: "threads" | "pids";
} | null {
  if (!row) return null;
  const pairs = [
    { used: row.threads_used, max: row.threads_max, kind: "threads" as const },
    { used: row.pids_used, max: row.pids_max, kind: "pids" as const },
  ];
  for (const p of pairs) {
    if (
      typeof p.used === "number" &&
      Number.isFinite(p.used) &&
      typeof p.max === "number" &&
      Number.isFinite(p.max) &&
      p.max > 0
    ) {
      return { used: p.used, max: p.max, kind: p.kind };
    }
  }
  return null;
}

const COUNT_FORMAT = new Intl.NumberFormat("en-US");

/**
 * `"190,840 / 192,146 threads"` — the magnitude the ratio cannot convey.
 *
 * §C1's rule ("a ratio against its own ceiling, never a bare count") is
 * honoured by construction: the ceiling is printed beside the count, and this
 * only ever appears alongside the percentage coord computed.
 */
export function formatSaturationCounts(
  row: SaturationCarrier | null | undefined
): string {
  const c = saturationCounts(row);
  if (!c) return "—";
  return `${COUNT_FORMAT.format(c.used)} / ${COUNT_FORMAT.format(c.max)} ${c.kind}`;
}

/**
 * The instrument label for `saturation_source`, or an explicit statement that
 * coord did not say.
 *
 * Withheld rather than guessed on purpose: without it `threads_used` changes
 * meaning silently when a publisher's cgroup probe fails and falls back to
 * `/proc`, and a reader who assumes one scope compares two different
 * quantities across ticks.
 */
export function saturationSourceLabel(
  source: string | null | undefined
): string {
  if (source === "cgroup") return "cgroup (counts tasks/threads)";
  if (source === "proc") return "/proc (counts thread-group leaders)";
  if (source === "job_object") return "Windows job object";
  if (source == null) return "instrument not reported";
  return `instrument unknown (${source})`;
}

/** Operator-facing wording for a saturation axis that carries no ratio. */
export const SATURATION_REPORT_MEANING: Record<SaturationReport, string> = {
  measured: "coord computed this ratio from the counts this row carries.",
  gap:
    "this publisher HAS a saturation probe and coord could not form a ratio " +
    "from what it sent — a ceiling without its count, or a count without a " +
    "ceiling. A failed measurement, not an absent one, and coord grades it " +
    "unknown rather than skipping it.",
  unmeasured:
    "this machine's publisher predates the saturation probe: it reports no " +
    "task count and no ceiling. Every runner reads this way until it is next " +
    "rebuilt, and no running runner may be restarted to hurry that. Unknown " +
    "is the correct reading for this window — it is NOT healthy, and it is " +
    "NOT zero.",
  unreported:
    "coord did not report this axis at all — a coord that predates it. " +
    "Unknown, not unguarded.",
};

// ---------------------------------------------------------------------------
// Admission — the VERDICT, which the server owns end to end
// ---------------------------------------------------------------------------

export type RowTone = "ok" | "warn" | "critical" | "unknown";

/**
 * The row's admission state, normalized.
 *
 * Anything the server did not say — field absent (coord predates the floor
 * PR), `null`, or a value this build does not recognize (coord ahead of this
 * build) — is `unknown`. Never `ok`: a client that reads silence as "fine" is
 * the false-safe §C3 exists to forbid, and it is exactly how a not-yet-deployed
 * server would have painted the whole fleet green.
 */
export function rowHeadroom(
  row: Pick<ResourceSampleRow, "headroom"> | null | undefined
): Headroom {
  const h = row?.headroom;
  if (typeof h !== "string" || !HEADROOM_VALUES.has(h)) return "unknown";
  return h as Headroom;
}

/**
 * The THREAD axis's own grade, read with exactly the same discipline as
 * [`rowHeadroom`]: an absent field (a coord that predates it) and an
 * unrecognised word (a coord ahead of this build) both read `unknown`, never
 * `ok`. A client that reads silence as "fine" is the false-safe §C3 forbids.
 *
 * Kept separate from `rowHeadroom` rather than parameterised over the key,
 * because the two answer different questions — one is "is a guard refusing
 * work", the other is "how close is that process to the ceiling nothing
 * enforces" — and a shared accessor would invite folding them back together.
 */
export function threadHeadroom(
  row: Pick<ResourceSampleRow, "thread_headroom"> | null | undefined
): Headroom {
  const h = row?.thread_headroom;
  if (typeof h !== "string" || !HEADROOM_VALUES.has(h)) return "unknown";
  return h as Headroom;
}

/**
 * Why a row reads `unknown`, for the operator-facing explanation.
 *
 * The three cases have different fixes and must not share one sentence:
 * `absent` is a coord that predates the field, `unrecognized` is a coord
 * AHEAD of this build, and `recognized` is coord itself saying it has no
 * opinion. All three still render unknown — this only picks the wording.
 */
export function headroomReport(
  row: Pick<ResourceSampleRow, "headroom"> | null | undefined
): "absent" | "recognized" | "unrecognized" {
  const h = row?.headroom;
  if (h == null) return "absent";
  if (typeof h === "string" && HEADROOM_VALUES.has(h)) return "recognized";
  return "unrecognized";
}

/**
 * Tone for the row — **derived from the server's admission verdict, never
 * from the pressure ratio.**
 *
 * Freshness still dominates: a stale or absent sample is `unknown` whatever
 * its last verdict was, because coord computed that verdict against numbers
 * that have stopped being true.
 */
export function headroomTone(
  freshness: Freshness,
  headroom: Headroom
): RowTone {
  if (freshness !== "fresh") return "unknown";
  switch (headroom) {
    case "breach":
      return "critical";
    case "warn":
      return "warn";
    case "ok":
      return "ok";
    default:
      return "unknown";
  }
}

/**
 * Short operator-facing name for an admission state — in the VERB of what
 * happens to the work, because that is the difference `breach` and `warn` now
 * carry: refused vs delayed.
 */
export const HEADROOM_LABEL: Record<Headroom, string> = {
  ok: "accepting work",
  warn: "work may wait",
  breach: "work refused",
  unknown: "unknown",
};

export const FLOOR_VERDICT_LABEL: Record<FloorVerdict, string> = {
  reject: "rejects",
  defer: "defers",
};

export const FLOOR_VERDICT_HINT: Record<FloorVerdict, string> = {
  reject: "hard-refuses the job outright — the work fails now",
  defer:
    "holds the work until the resource frees — the work is late, not failed",
};

export const FLOOR_BASIS_LABEL: Record<FloorBasis, string> = {
  commit_available: "free commit",
  mem_available: "available memory",
  disk_free: "free disk",
};

/**
 * The server's amber margin as `"x1.5"`, or `"not reported"`.
 *
 * A separate function only so the "we did not get one" case cannot be
 * silently rendered as a plausible default.
 */
export function formatWarnMargin(margin: number | null | undefined): string {
  if (margin == null || !Number.isFinite(margin) || margin <= 0) {
    return "not reported";
  }
  return `x${margin}`;
}

export const PRESSURE_FLOOR_BASIS_LABEL: Record<PressureFloorBasis, string> = {
  swap_ratio: "swap used",
  thread_ratio: "of the task ceiling",
};

/**
 * `"50% swap used"` — a pressure threshold's value and the quantity it is
 * measured on. A percentage, because that is the axis `pressure` itself is
 * rendered on: the two must be directly comparable by eye or the threshold
 * tells the operator nothing about the number beside it.
 */
/** Short axis name for the row label — derived from the basis, not assumed. */
export function pressureAxisLabel(
  basis: PressureFloorBasis | string | null | undefined
): string {
  if (basis === "swap_ratio") return "swap";
  if (basis === "thread_ratio") return "saturation";
  return String(basis ?? "pressure");
}

/**
 * True when a threshold is measured on the swap ratio, an axis a row may or
 * may not carry (`rowShowsSwapAxis`).
 */
export function pressureAxisIsSwap(
  basis: PressureFloorBasis | string | null | undefined
): boolean {
  return basis === "swap_ratio";
}

/**
 * Each `HeadroomBasis` in words, taken from the label maps this module already
 * holds. "set by …" therefore names the quantity of a threshold line in the
 * Admission column in that line's own words: the byte columns'
 * `FLOOR_BASIS_LABEL`, and the swap and saturation lines' labels.
 */
export const HEADROOM_BASIS_LABEL: Record<HeadroomBasis, string> = {
  disk_free: FLOOR_BASIS_LABEL.disk_free,
  other_volume: "another volume",
  commit_available: FLOOR_BASIS_LABEL.commit_available,
  mem_available: FLOOR_BASIS_LABEL.mem_available,
  swap: pressureAxisLabel("swap_ratio"),
  threads: pressureAxisLabel("thread_ratio"),
};

/**
 * `"swap"` in "set by swap": WHICH reading set a `warn` or `breach`, in words,
 * or `null` when there is nothing to name.
 *
 * Only a warn or a breach names one. Coord serves `headroom_source: null` on
 * an `ok` row ("nothing set a worst grade"), and an `unknown` verdict has no
 * reading to point at. A source coord did not send, from a coord that
 * predates the field, names nothing rather than a guess.
 *
 * `other_volume` names its volume, because it is the one basis whose remedy is
 * not on the row. With `nameVolume: false` (presentation mode) the label is
 * withheld: a label someone typed can name a client, and the style guide's
 * "Positions, not names" rule applies. A basis this build does not know comes
 * from a newer coord. It reads as coord's own word with underscores replaced
 * by spaces, never as a guess at one of ours.
 */
export function headroomSetBy(
  headroom: Headroom,
  source: HeadroomSource | null | undefined,
  { nameVolume = true }: { nameVolume?: boolean } = {}
): string | null {
  if (headroom !== "warn" && headroom !== "breach") return null;
  const basis: unknown = source?.basis;
  if (typeof basis !== "string" || basis.trim() === "") return null;
  if (basis === "other_volume") {
    const volume: unknown = source?.volume;
    return nameVolume && typeof volume === "string" && volume.trim() !== ""
      ? `volume ${volume}`
      : HEADROOM_BASIS_LABEL.other_volume;
  }
  return Object.prototype.hasOwnProperty.call(HEADROOM_BASIS_LABEL, basis)
    ? HEADROOM_BASIS_LABEL[basis as HeadroomBasis]
    : basis.replace(/_/g, " ");
}

export function formatPressureFloor(
  floor: EffectivePressureFloor | null | undefined,
  fractionDigits = 0
): string {
  if (
    !floor ||
    !Number.isFinite(floor.ratio) ||
    floor.ratio < 0 ||
    floor.ratio > 1
  ) {
    return "unknown";
  }
  const basis = PRESSURE_FLOOR_BASIS_LABEL[floor.basis] ?? floor.basis;
  const pct =
    fractionDigits > 0
      ? `${(floor.ratio * 100).toFixed(fractionDigits)}%`
      : formatPercent(floor.ratio);
  return `${pct} ${basis}`;
}

/** `"4.0 GB free commit"` — the floor's value and the column it is measured on. */
export function formatFloor(floor: EffectiveFloor | null | undefined): string {
  if (!floor || !Number.isFinite(floor.bytes) || floor.bytes < 0) {
    return "unknown";
  }
  const basis = FLOOR_BASIS_LABEL[floor.basis] ?? floor.basis;
  return `${formatBytes(floor.bytes)} ${basis}`;
}

// ---------------------------------------------------------------------------
// Ratios — §C1: "as a ratio against its own ceiling, never a bare megabyte"
// ---------------------------------------------------------------------------

/** `part / whole` in [0, 1], or null when either side is missing/zero. */
export function safeRatio(
  part: number | null | undefined,
  whole: number | null | undefined
): number | null {
  if (part == null || whole == null) return null;
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) {
    return null;
  }
  return Math.min(1, Math.max(0, part / whole));
}

export function formatPercent(ratio: number | null | undefined): string {
  if (ratio == null || !Number.isFinite(ratio)) return "—";
  return `${Math.round(ratio * 100)}%`;
}

const UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];

/** Human byte count. Only ever used ALONGSIDE a ratio, never instead of one. */
export function formatBytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const neg = n < 0;
  let v = Math.abs(n);
  let u = 0;
  while (v >= 1024 && u < UNITS.length - 1) {
    v /= 1024;
    u += 1;
  }
  const s = v >= 100 || u === 0 ? v.toFixed(0) : v.toFixed(1);
  return `${neg ? "-" : ""}${s} ${UNITS[u]}`;
}

/** `free / total` rendered as "12.3 GB / 100 GB (12%)". */
export function formatRatioOfCeiling(
  part: number | null | undefined,
  whole: number | null | undefined
): string {
  const r = safeRatio(part, whole);
  if (r == null) return "—";
  return `${formatBytes(part)} / ${formatBytes(whole)} (${formatPercent(r)})`;
}

export function formatAge(secs: number | null | undefined): string {
  if (secs == null || !Number.isFinite(secs)) return "unknown";
  if (secs < 60) return `${Math.max(0, Math.round(secs))}s ago`;
  if (secs < 3600) return `${Math.round(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.round(secs / 3600)}h ago`;
  return `${Math.round(secs / 86400)}d ago`;
}

// ---------------------------------------------------------------------------
// The coupled WSL lane — §C3 / honest bound #1
// ---------------------------------------------------------------------------

/**
 * WSL headroom that can ACTUALLY be spent, given the host lane on the same
 * machine.
 *
 * WSL returns idle pages to Windows, so `memory=<N>GB` in `.wslconfig` is a
 * *ceiling*, not a reservation. The lanes are coupled: real WSL headroom is
 * `min(ceiling − used, host_free)`. A WSL row reading "9 GB free" beside a host
 * at 900 MB free commit — the literal 2026-08-02 state — is showing memory that
 * cannot be spent.
 *
 * Do NOT re-attribute the reclaim above to a `.wslconfig` `pageReporting=true`
 * key. That attribution was measured false: WSL 2.7.12.0 does not recognise the
 * key at all, and neither fleet box sets it. What IS still presumed rather than
 * measured is that reclaim is on by *default* on these builds — the coupled
 * figure this function returns depends on it, so treat it as an assumption this
 * surface rests on, not as something the code below establishes.
 * `qontinui-claude-config/knowledge-base/qontinui-specific/machine-resources.md`
 * §2 carries both measurements.
 *
 * Returns `null` when either side is missing: a coupled figure derived from
 * one half is not a coupled figure, and guessing the other half would be the
 * fabrication this whole surface exists to avoid.
 */
export function coupledWslHeadroomBytes(
  wslRow: Pick<ResourceSampleRow, "mem_available_bytes"> | null | undefined,
  hostRow: Pick<ResourceSampleRow, "commit_available_bytes"> | null | undefined
): number | null {
  const wslFree = wslRow?.mem_available_bytes;
  const hostFree = hostRow?.commit_available_bytes;
  if (wslFree == null || hostFree == null) return null;
  if (!Number.isFinite(wslFree) || !Number.isFinite(hostFree)) return null;
  return Math.min(wslFree, hostFree);
}

/** True when the host lane is the binding constraint on this WSL lane. */
export function hostIsBindingConstraint(
  wslRow: Pick<ResourceSampleRow, "mem_available_bytes"> | null | undefined,
  hostRow: Pick<ResourceSampleRow, "commit_available_bytes"> | null | undefined
): boolean {
  const wslFree = wslRow?.mem_available_bytes;
  const hostFree = hostRow?.commit_available_bytes;
  if (wslFree == null || hostFree == null) return false;
  return hostFree < wslFree;
}

// ---------------------------------------------------------------------------
// Row assembly — devices with no sample must still appear, as UNKNOWN
// ---------------------------------------------------------------------------

export interface FleetDeviceRef {
  device_id: string;
  hostname?: string;
  state?: string;
  /** Coord's raw CI-runner status; `not_listed` names a registration GitHub stopped listing. */
  ci_runner_status?: string | null;
  /** Coord's `last_seen_at`; a `ci_unrefreshed` row is aged from it. */
  last_seen_at?: string | null;
}

/** One rendered line of the strip. */
export interface StripRow {
  key: string;
  deviceId: string;
  /** hostname when coord knows one, device_id otherwise (§C2's join key). */
  displayName: string;
  lane: string | null;
  laneInstance: string | null;
  freshness: Freshness;
  /**
   * The sample's age NOW (`effectiveAgeSecs`), which is what `freshness` is
   * judged on and what a cell prints. `sample.age_secs` stands still while
   * polls fail. `null` without a sample.
   */
  ageSecs: number | null;
  /** null for a device that reported nothing at all. */
  sample: ResourceSampleRow | null;
  /** The `host` lane row for this same device, when one exists. */
  hostSample: ResourceSampleRow | null;
}

/** One machine's block: its display name plus its per-lane rows. */
export interface MachineGroup {
  deviceId: string;
  /**
   * Coord's hostname for the device, when its device list carries one — what
   * a presentation alias links on, beside the device id, so this block reads
   * as the same machine every other panel names.
   */
  hostname?: string;
  displayName: string;
  state?: string;
  /** Carried from the device so the badge can say `not_listed` (`deviceRowStateLabel`). */
  ci_runner_status?: string | null;
  /** Carried from the device so a `ci_unrefreshed` badge can carry its age. */
  last_seen_at?: string | null;
  rows: StripRow[];
}

/**
 * Join coord's device list to the samples.
 *
 * The device list is the spine on purpose. §C3: *a machine with no recent
 * sample renders `unknown`, never `healthy`* — a machine that simply vanishes
 * from the table is indistinguishable from one that was never registered, and
 * that is the six-day-silent-lane failure mode. So every known device gets a
 * block; one with no sample gets a single `unknown` row.
 *
 * Devices are keyed on hostname with `device_id` as fallback, matching
 * `useDeviceStatusStream`, so this joins cleanly to `MachineCard`'s grouping.
 *
 * A sample whose `device_id` is not in the device list is still rendered
 * (under its raw id) rather than dropped: silently discarding a machine that
 * is publishing capacity would be the same class of lie in the other
 * direction.
 */
export function buildMachineGroups(
  devices: FleetDeviceRef[],
  latest: ResourceSampleRow[],
  /** Wall-clock seconds since `latest` arrived — see `effectiveAgeSecs`. */
  sinceFetchSecs = 0
): MachineGroup[] {
  const byDevice = new Map<string, ResourceSampleRow[]>();
  for (const row of latest) {
    const list = byDevice.get(row.device_id);
    if (list) list.push(row);
    else byDevice.set(row.device_id, [row]);
  }

  const known = new Map<string, FleetDeviceRef>();
  for (const d of devices) known.set(d.device_id, d);
  // Samples from devices coord's health list does not carry.
  for (const deviceId of byDevice.keys()) {
    if (!known.has(deviceId)) known.set(deviceId, { device_id: deviceId });
  }

  const groups: MachineGroup[] = [];
  for (const [deviceId, device] of known) {
    const displayName = device.hostname || deviceId;
    const samples = (byDevice.get(deviceId) ?? [])
      .slice()
      .sort(
        (a, b) =>
          a.lane.localeCompare(b.lane) ||
          (a.lane_instance ?? "").localeCompare(b.lane_instance ?? "")
      );
    const hostSample = samples.find((s) => s.lane === "host") ?? null;

    const rows: StripRow[] =
      samples.length > 0
        ? samples.map((s) => ({
            key: rowAnchor(s),
            deviceId,
            displayName,
            lane: s.lane,
            laneInstance: s.lane_instance,
            freshness: classifyFreshness(s, sinceFetchSecs),
            ageSecs: effectiveAgeSecs(s, sinceFetchSecs),
            sample: s,
            hostSample,
          }))
        : [
            {
              key: `${deviceId}|—`,
              deviceId,
              displayName,
              lane: null,
              laneInstance: null,
              freshness: "unknown",
              ageSecs: null,
              sample: null,
              hostSample: null,
            },
          ];

    groups.push({
      deviceId,
      ...(device.hostname ? { hostname: device.hostname } : {}),
      displayName,
      state: device.state,
      ...(device.ci_runner_status !== undefined
        ? { ci_runner_status: device.ci_runner_status }
        : {}),
      ...(device.last_seen_at !== undefined
        ? { last_seen_at: device.last_seen_at }
        : {}),
      rows,
    });
  }

  groups.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return groups;
}

export interface FleetAdmissionSummary {
  /** Fresh lanes the SERVER says are at or below their floor. */
  breach: number;
  /** Fresh lanes the server says are approaching their floor. */
  warn: number;
  /** Lanes whose newest sample has stopped being current. */
  stale: number;
  /**
   * Lanes (or whole machines) with no usable sample, and fresh lanes coord
   * reports no admission state for. Counted separately from `breach` because
   * it is a different claim — not healthy, and not known to be refusing work.
   */
  unknown: number;
}

/**
 * The counts the page hoists onto the collapsed "System details" header.
 *
 * Hoisted for the same reason the unhealthy-machine count already is: a red
 * fleet state must not hide behind a click. A machine that has stopped
 * accepting work is a red fleet state — it is the one this plan was written
 * after.
 *
 * Counted from `headroom`, the same verdict the row is coloured from, so the
 * header and the table can never disagree.
 *
 * `unknown` is reported alongside rather than folded into either bucket. It
 * is neither "fine" nor "breaching", and collapsing it into the first is
 * precisely the false-safe §C3 forbids.
 */
export function summarizeFleetAdmission(
  devices: FleetDeviceRef[],
  latest: ResourceSampleRow[],
  sinceFetchSecs = 0
): FleetAdmissionSummary {
  const summary: FleetAdmissionSummary = {
    breach: 0,
    warn: 0,
    stale: 0,
    unknown: 0,
  };
  for (const group of buildMachineGroups(devices, latest, sinceFetchSecs)) {
    for (const row of group.rows) {
      if (row.freshness === "unknown") {
        summary.unknown += 1;
        continue;
      }
      if (row.freshness === "stale") {
        summary.stale += 1;
        continue;
      }
      switch (rowHeadroom(row.sample)) {
        case "breach":
          summary.breach += 1;
          break;
        case "warn":
          summary.warn += 1;
          break;
        case "ok":
          break;
        default:
          summary.unknown += 1;
      }
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Effective floors — §C3's last requirement, now READ rather than declared
// ---------------------------------------------------------------------------
//
// This module used to carry a `LANE_FLOORS` table of documented constants
// transcribed out of the publishers' source (5 GiB free commit, 4 GiB sysinfo
// available memory, …). It is gone: coord now reports the floor it is
// ACTUALLY enforcing per row (`floor` / `disk_floor`), and a transcribed
// constant beside a reported one is a second source of truth that drifts
// silently the first time somebody edits the real one. Whatever this surface
// says about a floor now comes from the same place the admission decision
// does.
//
// Where coord reports no floor, the row says so — see `describeFloor`.

export interface FloorDetail {
  /** `"4.0 GB free commit"` or `"50% swap used"`. */
  value: string;
  /** Which axis, so a reader knows which way "worse" runs. */
  axis: ThresholdAxis;
  /**
   * The preposition that makes the direction right: `"below"` for a byte
   * floor, `"at or above"` for a pressure ceiling.
   *
   * A property of the AXIS, not of the verdict — a rejecting enforcer under
   * an unenforced primary still needs its preposition, and deriving this
   * from the verdict silently dropped it there.
   */
  direction: string;
  /**
   * Whether something actually acts at this threshold (`reject` / `defer`).
   *
   * False for `unset` (reported, nothing enforces it) and for `unknown`. The
   * primary line withholds its direction word when this is false: there is
   * no behaviour to describe, and "below 4.0 GB" implies one.
   */
  enforced: boolean;
  /**
   * Normalized verdict — FOUR states, because they have four causes and the
   * operator's next move differs by cause.
   *
   * `"unset"` — coord reported `null`: a threshold nothing enforces.
   * `"unreported"` — the field was absent: an older coord said nothing.
   * `"unrecognized"` — a value this build cannot read: a newer coord.
   * …plus the two real verdicts. Only the real two inherit a verb.
   */
  verdict: FloorVerdict | "unset" | "unreported" | "unrecognized";
  /** What to print for the verdict — the label, or the raw string. */
  verdictLabel: string;
  /** Normalized provenance, or `"unknown"`. */
  source: "policy" | "default" | "unknown";
  sourceLabel: string;
  /**
   * The SECOND enforcer on the same column — the one that refuses rather
   * than waits.
   *
   * `"present"` carries its own value and provenance. `"none"` means coord
   * said there is no rejecting enforcer here; `"not-reported"` means coord
   * never mentioned one (an older coord). The three are kept apart because
   * "nothing refuses work on this column" and "nobody told us" are different
   * claims, and only the first is safe to act on.
   */
  reject:
    | {
        kind: "present";
        value: string;
        source: "policy" | "default" | "unknown";
        sourceLabel: string;
      }
    /** The rejecting enforcer IS this floor — printing it again says nothing. */
    | { kind: "same" }
    /**
     * Coord reported a rejecting threshold this build cannot read.
     *
     * NOT `"none"`: that renders as "no rejecting enforcer governs this
     * column", an affirmative claim about the fleet. Letting a NaN or an
     * out-of-range number produce it would turn unreadable into safe — the
     * false-safe this surface exists to remove.
     */
    | { kind: "unreadable" }
    | { kind: "none" }
    | { kind: "not-reported" };
  /**
   * Whether the rejecting threshold really is past the primary in this axis's
   * direction (lower on a byte floor, higher on a ceiling).
   *
   * The copy claims that ordering is deliberate; when coord sends thresholds
   * the other way round, the claim is withheld rather than asserted over the
   * data.
   */
  rejectIsPastPrimary: boolean;
}

/**
 * Normalize a wire verdict.
 *
 * Three failure modes, three different words. `null` is a threshold coord
 * reports and nothing acts on (`min_free_mem_bytes_wsl` is exactly this: a
 * §D1 control that validates and versions with no consumer). An unrecognized
 * string is a coord this build cannot read. Neither may borrow the verb of
 * the milder arm — that is the defect this whole task removes, one field
 * over.
 */
function normalizeVerdict(raw: unknown): {
  verdict: FloorDetail["verdict"];
  label: string;
} {
  if (raw === "reject" || raw === "defer") {
    return { verdict: raw, label: FLOOR_VERDICT_LABEL[raw] };
  }
  if (raw === null) return { verdict: "unset", label: "set, not enforced" };
  if (raw === undefined) {
    return { verdict: "unreported", label: "verdict not reported" };
  }
  return {
    verdict: "unrecognized",
    label: `verdict unknown (${String(raw)})`,
  };
}

/** True only for a verdict something actually acts on. */
function isEnforced(v: FloorDetail["verdict"]): v is FloorVerdict {
  return v === "reject" || v === "defer";
}

function normalizeSource(raw: unknown): {
  source: "policy" | "default" | "unknown";
  label: string;
} {
  if (raw === "policy" || raw === "default") return { source: raw, label: raw };
  return { source: "unknown", label: `source unknown (${String(raw)})` };
}

/**
 * One line of floor detail for a row, or `null` when coord reported none.
 *
 * `null` is the pre-deployment state and is rendered as an explicit
 * "not reported", never as "no floor" — a lane with no stated floor reads as
 * unconstrained, which is the false-safe in the other direction.
 *
 * ## Why the enums are whitelisted at runtime
 *
 * `verdict` and `source` are JSON, not TypeScript. An unrecognized `verdict`
 * must NOT fall into the `defer` arm: this field's previous spelling was
 * `"rejects"`/`"defers"` and carried a third value, so a coord one version off
 * would have told an operator that a hard-refusing lane merely waits — the
 * same false-safe this whole change exists to remove, one field over. Same
 * for `source`: silence about who set a number is not "coord's default".
 *
 * Unrecognized values are surfaced as `unknown` WITH the raw string, so the
 * operator sees that something was reported and that this build could not
 * read it, rather than a confidently wrong word.
 */
export function describeFloor(
  floor: EffectiveFloor | null | undefined
): FloorDetail | null {
  // A negative floor is not a small floor; it is a corrupt one, and
  // `Number.isFinite(-1)` would let it print as "-1.0 B free commit".
  if (!floor || !Number.isFinite(floor.bytes) || floor.bytes < 0) return null;
  const v = normalizeVerdict(floor.verdict);
  const src = normalizeSource(floor.source);

  // Three-way, not two: `undefined` is "an older coord never mentioned a
  // rejecting enforcer" and `null` is "coord says there is none". Collapsing
  // them would let a silent coord read as a column nothing refuses work on.
  let reject: FloorDetail["reject"];
  if (floor.reject_bytes === undefined) {
    reject = { kind: "not-reported" };
  } else if (floor.reject_bytes === null) {
    // ONLY an explicit null is "there is no rejecting enforcer". A value we
    // cannot read is a different claim — see the `unreadable` arm below.
    reject = { kind: "none" };
  } else if (!Number.isFinite(floor.reject_bytes) || floor.reject_bytes < 0) {
    reject = { kind: "unreadable" };
  } else if (v.verdict === "reject" && floor.reject_bytes === floor.bytes) {
    // The one enforcer on this column already rejects, and the primary badge
    // says so. A second identical clause reads as two guards where there is
    // one — the same "corroboration from one instrument printed twice" the
    // host-lane swap rule exists to prevent.
    reject = { kind: "same" };
  } else {
    const rsrc = normalizeSource(floor.reject_source);
    reject = {
      kind: "present",
      value: formatFloor({ ...floor, bytes: floor.reject_bytes }),
      source: rsrc.source,
      sourceLabel: rsrc.label,
    };
  }

  return {
    value: formatFloor(floor),
    axis: "bytes",
    // Byte floors run downward: the guard acts BELOW the number.
    direction: AXIS_DIRECTION.bytes,
    enforced: isEnforced(v.verdict),
    verdict: v.verdict,
    verdictLabel: v.label,
    source: src.source,
    sourceLabel: src.label,
    reject,
    // Past = LOWER on this axis.
    rejectIsPastPrimary:
      typeof floor.reject_bytes === "number" &&
      Number.isFinite(floor.reject_bytes) &&
      floor.reject_bytes <= floor.bytes,
  };
}

/**
 * The same description for a threshold on the PRESSURE axis.
 *
 * Identical rules — `null` vs absent, unrecognized enums degrading to an
 * explicit unknown, a rejecting enforcer reported separately — with the
 * direction **inverted**: this is a ceiling, so the guard acts *at or above*
 * it, and the copy has to say that or it inverts the meaning for the reader.
 */
export function describePressureFloor(
  floor: EffectivePressureFloor | null | undefined
): FloorDetail | null {
  // A ratio outside [0, 1] is not a threshold on this axis; `pressure` is
  // normalized, so 1.2 would be unreachable and 110% unreadable.
  if (
    !floor ||
    !Number.isFinite(floor.ratio) ||
    floor.ratio < 0 ||
    floor.ratio > 1
  ) {
    return null;
  }
  const v = normalizeVerdict(floor.verdict);
  const src = normalizeSource(floor.source);

  let reject: FloorDetail["reject"];
  if (floor.reject_ratio === undefined) {
    reject = { kind: "not-reported" };
  } else if (floor.reject_ratio === null) {
    reject = { kind: "none" };
  } else if (
    !Number.isFinite(floor.reject_ratio) ||
    floor.reject_ratio < 0 ||
    floor.reject_ratio > 1
  ) {
    reject = { kind: "unreadable" };
  } else if (v.verdict === "reject" && floor.reject_ratio === floor.ratio) {
    reject = { kind: "same" };
  } else {
    const rsrc = normalizeSource(floor.reject_source);
    reject = {
      kind: "present",
      // Two ratios that differ can round to the same whole percent, which
      // would print one number twice under two badges. Escalate precision
      // rather than render a collision.
      value: formatPressureFloor(
        { ...floor, ratio: floor.reject_ratio },
        formatPercent(floor.reject_ratio) === formatPercent(floor.ratio) ? 1 : 0
      ),
      source: rsrc.source,
      sourceLabel: rsrc.label,
    };
  }

  return {
    value: formatPressureFloor(
      floor,
      reject.kind === "present" &&
        typeof floor.reject_ratio === "number" &&
        formatPercent(floor.reject_ratio) === formatPercent(floor.ratio)
        ? 1
        : 0
    ),
    axis: "ratio",
    // A ceiling runs the other way: the guard acts AT OR ABOVE the number.
    direction: AXIS_DIRECTION.ratio,
    enforced: isEnforced(v.verdict),
    verdict: v.verdict,
    verdictLabel: v.label,
    source: src.source,
    sourceLabel: src.label,
    reject,
    // Past = HIGHER on this axis. The opposite comparison from the byte side,
    // which is the whole reason this flag is computed per describer.
    rejectIsPastPrimary:
      typeof floor.reject_ratio === "number" &&
      Number.isFinite(floor.reject_ratio) &&
      floor.reject_ratio >= floor.ratio,
  };
}

/** What the temperature cell should say for one sample. */
export type CpuTempReading =
  | { kind: "value"; celsius: number; text: string }
  | { kind: "not_measurable_host" }
  | { kind: "unknown" };

/**
 * Decide the temperature cell for one sample (display only; no colour ramp).
 *
 * - a finite reading wins: whole-degree text `71 C` (0 is a legal reading);
 * - null / absent key is `unknown`, never `0 C`;
 * - a `wsl` lane is `not_measurable_host`: WSL2 exposes no
 *   `/sys/class/thermal` (plan D3), and the lane is a wire fact, not an
 *   inference;
 * - everything else with no reading is `unknown`. The wire row has NO OS
 *   field, and `commit_total_bytes` is NOT a Windows signal (the Linux runner
 *   publishes it too, `resource_sample.rs` `read_memory_status`), so a
 *   missing reading on a `host` row can be a dead sensor, a collector that
 *   predates the field, or a host that cannot measure it: it is never
 *   relabelled as an expected limitation.
 */
export function cpuTempReading(
  s: Pick<ResourceSampleRow, "cpu_temp_c" | "lane">
): CpuTempReading {
  const t = s.cpu_temp_c;
  if (typeof t === "number" && Number.isFinite(t)) {
    return { kind: "value", celsius: t, text: `${Math.round(t)} C` };
  }
  if (s.lane === "wsl") {
    return { kind: "not_measurable_host" };
  }
  return { kind: "unknown" };
}

/**
 * Above this a machine's CPU is called full: fewer than one in eight threads
 * idle. It words a cell; what alerts is coord's own, higher threshold.
 */
const CPU_FULL_ABOVE_PERMILLE = 875;

/** What a CPU busy cell says for one sample. */
export type CpuBusyReading =
  | { kind: "full" | "not_full"; permille: number; text: string }
  | { kind: "unknown"; reason: string; text: string };

/**
 * Decide the CPU busy cell for one sample, verdict first. Shared by the Dev Ops
 * strip and the computers console, so the two cannot disagree.
 *
 * A sample that is not `fresh` is unknown whatever it read: an old "not full"
 * is not a statement about now.
 */
export function cpuBusyReading(
  s: Pick<ResourceSampleRow, "cpu_busy_permille" | "lane">,
  fresh: boolean
): CpuBusyReading {
  const unknown = (reason: string): CpuBusyReading => ({
    kind: "unknown",
    reason,
    text: `CPU unknown · ${reason}`,
  });
  const p = s.cpu_busy_permille;
  if (!fresh) return unknown("sample too old");
  if (p === undefined) return unknown("not reported");
  if (p === null) {
    return unknown(
      s.lane === "host" ? "not measured" : "measured on the host lane only"
    );
  }
  if (!Number.isFinite(p) || p < 0 || p > 1000) return unknown("unreadable");
  const full = p > CPU_FULL_ABOVE_PERMILLE;
  return {
    kind: full ? "full" : "not_full",
    permille: p,
    text: `CPU ${full ? "full" : "not full"} · ${p / 10} % busy`,
  };
}

// ---------------------------------------------------------------------------
// Cgroup-slice memory + PSI (coord plan
// `2026-10-19-ci-nodes-run-the-tauri-runner-always-on-as-ci-node-role` Phase 0b)
//
// DISPLAY ONLY: coord grades these on its own `s11` axis of
// `device_resource_headroom_breach` (`Axis::S11`, graded by coord's
// `resource_headroom_slice`; `s10` is the host commit time-to-floor axis, not
// the slices). Nothing here feeds pressure, saturation or headroom. The one rule
// this module owns is the unmeasured rule: a NULL / absent column, a key the
// publisher could not read, and `slice_source: "not_supported"` are each
// rendered as an explicit "not measured" state, and NEVER as 0 — a stall of
// 0.0% and a stall nobody read are different facts. Conversely, a
// `cgroup_slices` map that names no slice (empty, or holding only the
// non-slice `cpu_attribution`) beside `slice_source: "linux_cgroup_v2"` is a
// reading that no watched slice exists, not an unmeasured one.
// ---------------------------------------------------------------------------

/** A number that is finite, else null. Strings (incl. `"max"`) are NOT numbers here. */
function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** A cgroup limit: bytes, `"max"` (= unlimited), or null (not measured). */
export type SliceLimit =
  | { kind: "bytes"; bytes: number }
  | { kind: "max" }
  | { kind: "unmeasured" };

function sliceLimit(v: unknown): SliceLimit {
  if (v === "max") return { kind: "max" };
  const n = finiteOrNull(v);
  return n == null ? { kind: "unmeasured" } : { kind: "bytes", bytes: n };
}

/** One slice's reading; every figure is `null` when the publisher did not read it. */
export interface SliceMemoryReading {
  name: string;
  /**
   * False when no memory reading was sent for the slice: it is named only in
   * `psi.slices`, or its `cgroup_slices` entry is null, not an object, or
   * carries none of the memory keys. Its memory figures below are then all
   * null and render as "memory not measured", not as a row of dashes.
   */
  memoryReported: boolean;
  memoryCurrent: number | null;
  memoryHigh: SliceLimit;
  memoryMax: SliceLimit;
  /** Monotonic counters since the cgroup was created; null = not measured. */
  eventsHigh: number | null;
  eventsMax: number | null;
  oomKill: number | null;
  /**
   * The slice's own PSI (`psi.slices.<slice>`: its `memory.pressure`,
   * `cpu.pressure` and `io.pressure`); null when no figure was sent for it.
   */
  psi: PsiFigures | null;
}

/** The PSI averages coord carries, each null when not measured. */
export interface PsiFigures {
  memorySomeAvg10: number | null;
  memoryFullAvg10: number | null;
  cpuSomeAvg10: number | null;
  cpuFullAvg10: number | null;
  ioSomeAvg10: number | null;
  ioFullAvg10: number | null;
  memorySomeAvg60: number | null;
  memoryFullAvg60: number | null;
  cpuSomeAvg60: number | null;
  cpuFullAvg60: number | null;
  ioSomeAvg60: number | null;
  ioFullAvg60: number | null;
}

/** The averaging window of a PSI figure. */
export type PsiWindow = "avg10" | "avg60";

/** True when `f` carries at least one measured figure. */
export function psiHasAnyFigure(f: PsiFigures): boolean {
  return Object.values(f).some((v) => v != null);
}

/**
 * Read one PSI block. `systemWide` drops the CPU `full` pair: the kernel
 * defines CPU `full` only for a cgroup, and since 5.13 prints a placeholder
 * `full ... avg10=0.00` line in `/proc/pressure/cpu` "for backward
 * compatibility" (Documentation/accounting/psi.rst). Shown, that placeholder
 * would read as a measured 0.0%. A slice's own `cpu.pressure` `full` is real
 * and is kept.
 */
function readPsiBlock(
  b: PsiBlock | null | undefined,
  { systemWide = false }: { systemWide?: boolean } = {}
): PsiFigures {
  const g = (
    r: PsiResource | null | undefined,
    half: "some" | "full",
    w: PsiWindow
  ) => finiteOrNull(r?.[half]?.[w]);
  const cpuFull = (w: PsiWindow) => (systemWide ? null : g(b?.cpu, "full", w));
  return {
    memorySomeAvg10: g(b?.memory, "some", "avg10"),
    memoryFullAvg10: g(b?.memory, "full", "avg10"),
    cpuSomeAvg10: g(b?.cpu, "some", "avg10"),
    cpuFullAvg10: cpuFull("avg10"),
    ioSomeAvg10: g(b?.io, "some", "avg10"),
    ioFullAvg10: g(b?.io, "full", "avg10"),
    memorySomeAvg60: g(b?.memory, "some", "avg60"),
    memoryFullAvg60: g(b?.memory, "full", "avg60"),
    cpuSomeAvg60: g(b?.cpu, "some", "avg60"),
    cpuFullAvg60: cpuFull("avg60"),
    ioSomeAvg60: g(b?.io, "some", "avg60"),
    ioFullAvg60: g(b?.io, "full", "avg60"),
  };
}

/**
 * A `cgroup_slices` / `psi.slices` key that names a slice. A systemd slice
 * unit always ends in `.slice` (`ci-runners.slice`, `agent-builds.slice`,
 * `qontinui-runner.slice`); a key that does not — the runner's
 * `cpu_attribution` today — is not a slice and must not render as one.
 */
export function isSliceKey(key: string): boolean {
  return key.endsWith(".slice") && key.length > ".slice".length;
}

export type SliceTelemetryReading =
  /** `slice_source: "not_supported"` — the publisher's OS has no cgroup v2. */
  | { kind: "not_supported" }
  /** Neither column carries a usable reading: older publisher / never read. */
  | { kind: "unmeasured" }
  | {
      kind: "measured";
      /** Sorted by name so the render is stable across polls. */
      slices: SliceMemoryReading[];
      /** System-wide PSI; every figure null when `psi.system` was not sent. */
      psiSystem: PsiFigures;
      /** `cgroup_slices` carried no reading although PSI was sent. */
      slicesUnmeasured: boolean;
    };

/** The `cgroup_slices` entry keys that carry a memory reading. */
const MEMORY_KEYS = [
  "memory_current",
  "memory_high",
  "memory_max",
  "events",
] as const;

/**
 * Decide the slice-telemetry cell for one sample.
 *
 * - `slice_source === "not_supported"` wins: it is the publisher saying the
 *   NULLs beside it mean *not applicable on this OS*, which is a different
 *   statement from *unread*.
 * - `cgroup_slices` is a reading when it names at least one slice, OR when
 *   it is an object beside `slice_source: "linux_cgroup_v2"`. The runner
 *   documents a map with no watched slice in it as a real answer — "the
 *   unified hierarchy was read and none of the watched slices exists here"
 *   (qontinui-runner `fleet/slice_telemetry.rs` `collect_from`) — and from its
 *   second sample on such a map can still hold `cpu_attribution`. Without the
 *   `linux_cgroup_v2` stamp nothing says the tree was read, so an empty map is
 *   unmeasured.
 * - `psi` is a reading when it carries at least one figure, system-wide or for
 *   a slice.
 * - neither → `unmeasured`; otherwise `measured`, with every figure that was
 *   not sent carried as `null` (the renderer prints it as "—", never `0`).
 */
export function sliceTelemetryReading(
  s: Pick<ResourceSampleRow, "cgroup_slices" | "psi" | "slice_source">
): SliceTelemetryReading {
  const source =
    typeof s.slice_source === "string"
      ? s.slice_source.trim().toLowerCase()
      : null;
  if (source === "not_supported") {
    return { kind: "not_supported" };
  }
  const isObj = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);

  const cgRaw = isObj(s.cgroup_slices) ? s.cgroup_slices : null;
  const cgNames = cgRaw ? Object.keys(cgRaw).filter(isSliceKey) : [];
  const cg =
    cgRaw && (cgNames.length > 0 || source === "linux_cgroup_v2")
      ? cgRaw
      : null;

  const psiRaw = isObj(s.psi) ? s.psi : null;
  const psiSystem = readPsiBlock(
    psiRaw && isObj(psiRaw.system) ? (psiRaw.system as PsiBlock) : null,
    { systemWide: true }
  );
  const psiSlicesRaw =
    psiRaw && isObj(psiRaw.slices)
      ? (psiRaw.slices as Record<string, unknown>)
      : null;
  const slicePsi = new Map<string, PsiFigures>();
  for (const name of Object.keys(psiSlicesRaw ?? {}).filter(isSliceKey)) {
    const block = psiSlicesRaw?.[name];
    const figures = readPsiBlock(isObj(block) ? (block as PsiBlock) : null);
    if (psiHasAnyFigure(figures)) slicePsi.set(name, figures);
  }
  const psiMeasured = psiHasAnyFigure(psiSystem) || slicePsi.size > 0;
  if (!cg && !psiMeasured) return { kind: "unmeasured" };

  const memoryNames = cg ? cgNames : [];
  const names = Array.from(
    new Set([...memoryNames, ...slicePsi.keys()])
  ).sort();
  const slices: SliceMemoryReading[] = names.map((name) => {
    const raw = memoryNames.includes(name) ? cg?.[name] : null;
    const e = (isObj(raw) ? raw : null) as CgroupSliceEntry | null;
    return {
      name,
      memoryReported: e != null && MEMORY_KEYS.some((k) => Object.hasOwn(e, k)),
      memoryCurrent: finiteOrNull(e?.memory_current),
      memoryHigh: sliceLimit(e?.memory_high),
      memoryMax: sliceLimit(e?.memory_max),
      eventsHigh: finiteOrNull(e?.events?.high),
      eventsMax: finiteOrNull(e?.events?.max),
      oomKill: finiteOrNull(e?.events?.oom_kill),
      psi: slicePsi.get(name) ?? null,
    };
  });
  return {
    kind: "measured",
    slices,
    psiSystem,
    slicesUnmeasured: cg == null,
  };
}

/**
 * One PSI block as text, `some/full` per resource, for one window:
 * `mem 1.5%/0.50% · cpu 3.0%/— · io —/—`. A figure the publisher did not send
 * prints `—`; a real 0 prints `0.0%`. `systemWide` prints CPU as `some` alone,
 * because system-wide CPU has no `full` figure (see `readPsiBlock`).
 */
export function psiLineText(
  f: PsiFigures,
  w: PsiWindow,
  { systemWide = false }: { systemWide?: boolean } = {}
): string {
  const pair = (some: number | null, full: number | null) =>
    `${formatPsi(some)}/${formatPsi(full)}`;
  const ten = w === "avg10";
  const cpu = systemWide
    ? formatPsi(ten ? f.cpuSomeAvg10 : f.cpuSomeAvg60)
    : ten
      ? pair(f.cpuSomeAvg10, f.cpuFullAvg10)
      : pair(f.cpuSomeAvg60, f.cpuFullAvg60);
  const mem = ten
    ? pair(f.memorySomeAvg10, f.memoryFullAvg10)
    : pair(f.memorySomeAvg60, f.memoryFullAvg60);
  const io = ten
    ? pair(f.ioSomeAvg10, f.ioFullAvg10)
    : pair(f.ioSomeAvg60, f.ioFullAvg60);
  return `mem ${mem} · cpu ${cpu} · io ${io}`;
}

/**
 * A PSI figure as text: `12.5%`, or `—` when not measured. A real 0 prints
 * `0.0%`. A figure between 0 and 1 keeps two decimals (`0.04%`), so a small
 * real stall — typical of `full` — does not round to a 0.0% that reads as none.
 */
export function formatPsi(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v > 0 && v < 1 ? v.toFixed(2) : v.toFixed(1)}%`;
}

/** A slice limit as text: `8.0 GB`, `no limit`, or `—` (not measured). */
export function formatSliceLimit(l: SliceLimit): string {
  if (l.kind === "max") return "no limit";
  if (l.kind === "bytes") return formatBytes(l.bytes);
  return "—";
}

// ---------------------------------------------------------------------------
// Host commit attribution + time-to-floor (plan
// `2026-11-05-devops-a-host-commit-climb-to-99-7-percent-names-no-consumer-and-reads-ok-two-minutes-out`
// D4). On 2026-11-05 a host climbed to 99.7% commit while this strip read
// `ok` two minutes out and nothing could name the process. Both readings are
// coord's; this module only decides how to SAY them, and an absent or null
// reading is UNKNOWN, never a blank cell.
// ---------------------------------------------------------------------------

/**
 * The ETA is SHOWN below this many seconds (plan D4: "under 10 minutes").
 *
 * A display rule, not a threshold: no guard acts on the ETA (plan D3 keeps it
 * out of `headroom` and out of dispatch), so this decides only when the line
 * is worth the operator's attention.
 */
export const COMMIT_ETA_SHOW_BELOW_SECS = 600;

/** Why a time-to-floor reads UNKNOWN — each says a different thing in the tooltip. */
export type CommitEtaUnknownReason =
  /** No state key: a coord that predates the state, and no ETA to show. */
  | "absent"
  /** `commit_floor_eta_state: null` — no commit floor to project onto. */
  | "null_state"
  /** Too few points, too little coverage or span. */
  | "sparse"
  /** The lane's newest sample is older than the stale window. */
  | "stale"
  /** coord could not read the raw window. */
  | "degraded"
  /** A state this build does not know — a coord newer than this page. */
  | "unrecognized"
  /** `falling` with no usable number: a contradiction, never a guess. */
  | "falling_without_eta";

export type CommitEtaReading =
  | { kind: "unknown"; reason: CommitEtaUnknownReason }
  /** coord says free commit is not falling — nothing to warn about, not shown. */
  | { kind: "not_falling" }
  /** coord says free commit is already at or below the floor. */
  | { kind: "at_floor" }
  /** A finite ETA at or beyond the display threshold — not shown. */
  | { kind: "far"; secs: number }
  /** A finite ETA inside the display threshold. */
  | { kind: "near"; secs: number; text: string };

/** "~1m 20s", "~45s" — seconds rounded, never a fabricated precision. */
export function formatEtaSecs(secs: number): string {
  const total = Math.max(0, Math.round(secs));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `~${m}m ${s}s` : `~${s}s`;
}

function usableEta(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

function etaFromSecs(eta: number): CommitEtaReading {
  if (eta >= COMMIT_ETA_SHOW_BELOW_SECS) return { kind: "far", secs: eta };
  return { kind: "near", secs: eta, text: `floor in ${formatEtaSecs(eta)}` };
}

/**
 * How to SAY coord's time-to-floor. The state decides; the number only
 * matters under `falling`.
 *
 * An ABSENT state is a coord that predates it: its `null` ETA cannot be told
 * apart from "not falling", so it is UNKNOWN — but a finite ETA it did serve is
 * coord's falling projection (that build set one only when falling), and is
 * shown as one.
 */
export function commitEtaReading(
  row: Pick<
    ResourceSampleRow,
    "commit_floor_eta_secs" | "commit_floor_eta_state"
  >
): CommitEtaReading {
  const eta = usableEta(row.commit_floor_eta_secs);
  if (
    !("commit_floor_eta_state" in row) ||
    row.commit_floor_eta_state === undefined
  ) {
    return eta == null
      ? { kind: "unknown", reason: "absent" }
      : etaFromSecs(eta);
  }
  const state: unknown = row.commit_floor_eta_state;
  switch (state) {
    case null:
      return { kind: "unknown", reason: "null_state" };
    case "falling":
      return eta == null
        ? { kind: "unknown", reason: "falling_without_eta" }
        : etaFromSecs(eta);
    case "not_falling":
      return { kind: "not_falling" };
    case "at_or_below_floor":
      return { kind: "at_floor" };
    case "sparse":
    case "stale":
    case "degraded":
      return { kind: "unknown", reason: state };
    default:
      return { kind: "unknown", reason: "unrecognized" };
  }
}

/** The tooltip for an UNKNOWN time-to-floor: the reason, in plain words. */
export function commitEtaUnknownText(reason: CommitEtaUnknownReason): string {
  switch (reason) {
    case "absent":
      return "coord did not report a time-to-floor state — a coord that predates it.";
    case "null_state":
      return "coord served no time-to-floor state for this lane — it has no commit floor to project onto.";
    case "sparse":
      return "coord could not fit a trend: too few recent samples, too little coverage, or too short a span.";
    case "stale":
      return "this lane's newest sample is older than the stale window, so an ETA would describe the past.";
    case "degraded":
      return "coord could not read this lane's recent samples, so it could not fit a trend.";
    case "unrecognized":
      return "coord reported a time-to-floor state this build cannot read — a coord newer than this page.";
    case "falling_without_eta":
      return "coord says free commit is falling but served no usable time-to-floor.";
  }
}

export type TopConsumerReading =
  | { kind: "unknown"; reason: "absent" | "null" | "malformed" }
  /** A reading with no readable process in it — still says how many were not. */
  | { kind: "none_readable"; scanned: number; unreadable: number }
  | {
      kind: "value";
      name: string;
      privateBytes: number;
      scanned: number;
      unreadable: number;
    };

function nonNegativeCount(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

/**
 * The host lane's TOP commit consumer, read defensively.
 *
 * coord sanitizes the payload, but a coord ahead of this build may reshape
 * it, so anything this build cannot read is `unknown` ("malformed") rather
 * than a guessed value — the same discipline as `rowHeadroom`.
 */
export function topConsumerReading(
  row: Pick<ResourceSampleRow, "top_consumers">
): TopConsumerReading {
  if (!("top_consumers" in row) || row.top_consumers === undefined) {
    return { kind: "unknown", reason: "absent" };
  }
  const tc = row.top_consumers;
  if (tc === null) return { kind: "unknown", reason: "null" };
  if (typeof tc !== "object" || !Array.isArray(tc.entries)) {
    return { kind: "unknown", reason: "malformed" };
  }
  const scanned = nonNegativeCount(tc.scanned);
  const unreadable = nonNegativeCount(tc.unreadable);
  if (scanned == null || unreadable == null) {
    return { kind: "unknown", reason: "malformed" };
  }
  // Largest first, whatever order arrived: the server promises descending,
  // and re-checking it costs nothing.
  let top: TopConsumerEntry | null = null;
  for (const e of tc.entries) {
    if (
      !e ||
      typeof e.name !== "string" ||
      nonNegativeCount(e.private_bytes) == null
    ) {
      return { kind: "unknown", reason: "malformed" };
    }
    if (!top || e.private_bytes > top.private_bytes) top = e;
  }
  if (!top) return { kind: "none_readable", scanned, unreadable };
  return {
    kind: "value",
    name: top.name,
    privateBytes: top.private_bytes,
    scanned,
    unreadable,
  };
}

/** Whether the top-consumer line is shown: only when the lane is at a floor. */
export function showsTopConsumer(headroom: Headroom): boolean {
  return headroom === "warn" || headroom === "breach";
}
