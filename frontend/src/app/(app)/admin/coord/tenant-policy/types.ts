/**
 * Level vocabularies for the tenant-policy page's fleet-policy dials: the
 * egress switches, the command-safety rewrite, permission-prompt capture,
 * permission auto-accept, the account-selection mode and image generation.
 * All are coord fleet-policy
 * domains; the wire shape — the fleet-policy view — lives with its client in
 * `@/lib/api/operations/tenantPolicy`.
 */

// ────────────────────────────── egress switches ──────────────────────────────

/**
 * The six outbound data flows a runner can send off its machine, each a
 * tenant-band coord fleet-policy domain with levels `on` | `off` (plan
 * `2026-10-10-spec-front-end-phase-9-generic-boundary`, C4). Coord's no-row
 * default is `on` for a hosted deployment and `off` for a coord started with
 * `COORD_DEPLOYMENT_PROFILE=self_hosted`; the read's `default_source` says
 * which.
 *
 * The runner enforces each switch where the flow's bytes would leave (C5), so a
 * flow that is off sends nothing — coord's ingest refusal is only a second
 * line. `appliesAtNextStart` marks the flows a runner reads at boot; for
 * Telemetry that holds for crash reports and traces only. The Telemetry switch
 * also governs Claude Code sessions' export to the machine's own telemetry
 * store: that export stays on the machine, and the switch is read when each
 * session starts.
 *
 * Telemetry covers arming proofs too, disclosed here ahead of the sender. Their
 * sender is a script, not the runner: it is to read the switch before each
 * repository's first send, and coord's door, once it lands, refuses as the
 * second line. So the row's next-start note does not apply to proofs. Records
 * of local cargo runs are under no switch.
 */
export const EGRESS_FLOWS = [
  {
    flow: "transcript_sync",
    domain: "egress_transcript_sync",
    label: "Transcript sync",
    description:
      "Claude Code session transcripts, and the tenant memory sync and memory queries that ride the same consent, are sent from each runner to this project's coord.",
    appliesAtNextStart: false,
  },
  {
    flow: "code_mirror",
    domain: "egress_code_mirror",
    label: "Code mirror",
    description:
      "Each runner pushes its agents' working branches to coord's git mirror about every five minutes. Turning this off also removes that protection against losing unpushed work with a machine.",
    appliesAtNextStart: false,
  },
  {
    flow: "terminal_stream",
    domain: "egress_terminal_stream",
    label: "Terminal streaming",
    description:
      "Live terminal output from runner sessions is streamed to coord and to this web console, and the console can attach to a runner's terminal.",
    appliesAtNextStart: false,
  },
  {
    flow: "telemetry",
    domain: "egress_telemetry",
    label: "Telemetry",
    description:
      "Crash reports, OpenTelemetry traces and UI error reports are sent from runners to the configured error-reporting and tracing services. On a machine that runs its own telemetry store for this project, this project's Claude Code sessions also record their usage there: models, effort, versions, tool decisions and token counts, never prompt or response text. That record stays on the machine. Turning this off stops that record within about a minute of each runner next reading the switch: Claude Code sessions that start after that do not record, and sessions already running keep recording until they end. Crash reports and traces follow each runner's next start. UI error reports and recent-crash notices stop once the runner has read the change. While it is on, a computer signed in to the organisation that owns the runner's source also reports the runner's own errors to that organisation, without their text. Arming proofs, the results of checking that a test fails without the change it covers, are sent to this project's coord. Each holds the repository, commit ids, times, the session, machine and agent ids, the names and file paths of the tests, metrics and entry points checked, and the results, never source code, diffs or logs. Turning this off stops them from the next send and deletes those still waiting on a machine. Records of local cargo runs (what was run, when, in which repository and on which commit, how long it waited and took, how it ended, how many tests ran, any reason given for skipping it, how short of memory the machine was, and the session, machine and agent ids) also go to this project's coord; this switch does not stop them.",
    appliesAtNextStart: true,
  },
  {
    flow: "update_check",
    domain: "egress_update_check",
    label: "Update check",
    description:
      "Runners ask GitHub's release feed whether a newer runner version exists, at startup and when asked.",
    appliesAtNextStart: false,
  },
  {
    flow: "skill_mirror",
    domain: "egress_skill_mirror",
    label: "Skill mirror",
    description:
      "Runners fetch the latest Claude skills and commands from the public qontinui-claude-config repository on GitHub; when off they serve the bundle built into the runner.",
    appliesAtNextStart: false,
  },
] as const;

export type EgressFlow = (typeof EGRESS_FLOWS)[number]["flow"];
export type EgressFlowSpec = (typeof EGRESS_FLOWS)[number];

export const EGRESS_LEVELS = ["on", "off"] as const;
export type EgressLevel = (typeof EGRESS_LEVELS)[number];

// ──────────────────────── command-safety rewrite dial ────────────────────────

/**
 * The fleet-policy domain the command-safety rewrite toggle writes. Levels:
 * `on` | `off`; coord's no-row default is `on`.
 *
 * When `on`, a runner adds a `PreToolUse` `Bash` hook to the settings carrier
 * it hands each Claude Code session, so a command Claude Code's built-in
 * safety check would stop on is denied with rewrite instructions instead of
 * prompting. The runner decides this at spawn, so a change reaches only
 * terminals and agent sessions started after it. Plan
 * `2026-10-03-runner-sessions-stop-on-builtin-command-safety-prompts` D5/D6.
 */
export const COMMAND_SAFETY_REWRITE_DOMAIN = "command_safety_rewrite";

export const COMMAND_SAFETY_REWRITE_LEVELS = ["on", "off"] as const;
export type CommandSafetyRewriteLevel =
  (typeof COMMAND_SAFETY_REWRITE_LEVELS)[number];

// ─────────────────────── permission-prompt capture dial ───────────────────────

/**
 * The fleet-policy domain the permission-prompt capture toggle writes. Levels:
 * `on` | `off`; coord's no-row default is `on` — set by coord's Phase 1
 * change of this plan (`PERMISSION_PROMPT_CAPTURE_DEFAULT`, not on coord's
 * main yet; this console's PR is ordered after it).
 *
 * When `on`, a runner registers a capture hook in the settings carrier it
 * hands each Claude Code session, and records every permission prompt that
 * session raises — the tool and its first command word, counts, first/last
 * seen, permission modes and redacted command excerpts, once an hour per
 * kind of prompt and per machine (the prompt's own wording is not in any hook
 * payload, plan Phase 0) — as a finding in this tenant's coord findings,
 * which the findings steward folds into one dossier per prompt class. A
 * separate consent from
 * {@link COMMAND_SAFETY_REWRITE_DOMAIN} because it sends command text. Like
 * that dial, the runner decides at spawn, so a change reaches only terminals
 * and agent sessions started after it. Plan
 * `2026-10-14-permission-prompts-are-never-recorded-so-guard-rules-grow-on-anecdote`
 * D6/D7.
 */
export const PERMISSION_PROMPT_CAPTURE_DOMAIN = "permission_prompt_capture";

export const PERMISSION_PROMPT_CAPTURE_LEVELS = ["on", "off"] as const;
export type PermissionPromptCaptureLevel =
  (typeof PERMISSION_PROMPT_CAPTURE_LEVELS)[number];

// ──────────────────────── permission auto-accept dial ────────────────────────

/**
 * The fleet-policy domain the permission auto-accept switch writes. Levels:
 * `on` | `off`; coord's no-row default is `on`
 * (`PERMISSION_AUTO_ACCEPT_DEFAULT`, Phase 1 of plan
 * `2026-10-23-runner-sessions-stop-at-permission-dialogs-so-accept-them-by-default-with-a-tenant-switch`).
 * A coord that does not know the domain answers a no-row `off` instead.
 *
 * Unlike {@link PERMISSION_PROMPT_CAPTURE_DOMAIN}, this one is decided LIVE,
 * per prompt (plan D2): every runner session's `PermissionRequest` hook asks
 * the runner, and the runner allows the prompt only when it has READ an `on`
 * from coord (an answered gate, D1). So a change reaches sessions that are
 * already running within one poll (the runner polls about every 45 s).
 * `AskUserQuestion`, plan approval (`ExitPlanMode`) and any prompt in `plan`
 * or `dontAsk` mode are never accepted (D3). The permission requests of
 * headless stream-json sessions are allowed unless the runner reads an
 * answered `off` from an explicit row (`resolved_scope` ≠ `none`), which
 * denies them; the session keeps running (D5).
 */
export const PERMISSION_AUTO_ACCEPT_DOMAIN = "permission_auto_accept";

export const PERMISSION_AUTO_ACCEPT_LEVELS = ["on", "off"] as const;
export type PermissionAutoAcceptLevel =
  (typeof PERMISSION_AUTO_ACCEPT_LEVELS)[number];

/**
 * Classify a served level the way the runner does
 * (`normalize_permission_auto_accept_level`: trimmed, ASCII-lowercased), so
 * the console and the runner agree that `"ON"` or `" off "` is a recognised
 * level. Anything else is `null`: UNKNOWN, which the runner treats as
 * neither on nor off. (JS `trim()` also strips U+FEFF, which Rust's
 * `str::trim` does not, and Rust's also strips U+0085 (NEL), which JS's does
 * not.)
 */
export function parsePermissionAutoAcceptLevel(
  raw: string | null | undefined
): PermissionAutoAcceptLevel | null {
  if (typeof raw !== "string") return null;
  // ASCII-only folding, as Rust's `to_ascii_lowercase`.
  const level = raw.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
  return (PERMISSION_AUTO_ACCEPT_LEVELS as readonly string[]).includes(level)
    ? (level as PermissionAutoAcceptLevel)
    : null;
}

// ───────────────────────── account-selection mode dial ─────────────────────────

/**
 * The fleet-policy domain carrying the fleet's Claude account-selection mode.
 * Mirrors the runner's `ACCOUNT_SELECTION_DOMAIN`
 * (`qontinui-runner/src-tauri/src/mcp/fleet_policy_poller.rs`).
 *
 * A runner FORCE-APPLIES a recognised mode over its own local mode, unless the
 * machine is pinned (`account_selection_pinned`, machine-global) — then the
 * local mode wins. Tenant-band for the reason the runner gives: the mode is a
 * machine-global fact, and a machine is not repo-scoped. Plan
 * `2026-10-01-fleet-account-selection-effective-mode-visibility-and-pin-safe-saves`
 * Phase 3.
 */
export const ACCOUNT_SELECTION_DOMAIN = "account_selection_mode";

/**
 * The levels this console offers. The last five are the runner's
 * `AccountSelectionMode::as_str` wire spellings, byte for byte; `off` is how
 * the console spells **no fleet opinion** — coord's own no-row fallback for an
 * unlisted domain, which the runner's `normalize_account_selection_level`
 * reads (like any level it does not recognise) as "no fleet opinion", so each
 * runner keeps its local mode.
 */
export const ACCOUNT_SELECTION_LEVELS = [
  "off",
  "manual",
  "least_usage",
  "highest_expected_usage",
  "weighted_random",
  "alternating_handoff",
] as const;
export type AccountSelectionLevel = (typeof ACCOUNT_SELECTION_LEVELS)[number];

/**
 * What a tenant with NO row resolves: `off`, no fleet opinion. The runner maps
 * a `resolved_scope: "none"` answer to "no fleet opinion" whatever level string
 * rides along, so this is the honest reading of the no-row case.
 */
export const ACCOUNT_SELECTION_DEFAULT_LEVEL: AccountSelectionLevel = "off";

/**
 * Normalise a served level the way the runner does — trimmed, ASCII
 * case-insensitive (it matches the runner for every realistic input; JS
 * `trim()` also strips U+FEFF, which Rust's `str::trim` does not) — and
 * return it only when it is one of the six known
 * levels. Anything else is `null`: UNKNOWN, never a guessed level (a guessed
 * mode is exactly what a runner would force-apply over every unpinned
 * machine).
 */
export function parseAccountSelectionLevel(
  raw: string | null | undefined
): AccountSelectionLevel | null {
  if (typeof raw !== "string") return null;
  // ASCII-only folding, as Rust's `to_ascii_lowercase`: `toLowerCase` would
  // also fold non-ASCII look-alikes the runner does not.
  const level = raw.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
  return (ACCOUNT_SELECTION_LEVELS as readonly string[]).includes(level)
    ? (level as AccountSelectionLevel)
    : null;
}

// ───────────────────────────── image generation dial ─────────────────────────────

/**
 * The fleet-policy domain that switches image generation per tenant, with a
 * per-repo override. Plan `2026-10-13-image-generation-and-visual-judgment`
 * Phase 12 (D1.7: it ships on, with off-switches at tenant and machine scope).
 *
 * Studio is to read it before each image request, naming the repo it is
 * generating for (`GET /coord/fleet-policy?domain=image_generation&repo=<owner/name>`
 * — Phase 12 step 3; no Studio build reads it yet), so
 * unlike the two dials above this one IS decided with a repo in hand — hence
 * the per-repo overrides. coord's no-row default is `on`; its PUT refuses any
 * level outside {@link IMAGE_GENERATION_LEVELS} (plus `inherit` on the repo
 * band) and any repo key that is not `owner/name`.
 */
export const IMAGE_GENERATION_DOMAIN = "image_generation";

export const IMAGE_GENERATION_LEVELS = ["on", "local_only", "off"] as const;
export type ImageGenerationLevel = (typeof IMAGE_GENERATION_LEVELS)[number];

/** coord's no-row default for the domain: what "nobody chose" resolves. */
export const IMAGE_GENERATION_DEFAULT_LEVEL: ImageGenerationLevel = "on";

/**
 * What a repo override can be set to. `inherit` clears it, so the repo
 * follows the tenant setting again (coord has no DELETE for a policy row).
 */
export const IMAGE_GENERATION_REPO_CHOICES = [
  "inherit",
  ...IMAGE_GENERATION_LEVELS,
] as const;
export type ImageGenerationRepoChoice =
  (typeof IMAGE_GENERATION_REPO_CHOICES)[number];

/**
 * A served level, matched EXACTLY — coord stores a canonical spelling or
 * refuses the write — or `null`: UNKNOWN, never a guessed level. A spelling
 * coord would refuse today can still be served by a row written before its
 * vocabulary existed, and guessing which level it meant is how a console
 * starts showing "on" for a repo studio treats as something else.
 */
export function parseImageGenerationLevel(
  raw: string | null | undefined
): ImageGenerationLevel | null {
  return typeof raw === "string" &&
    (IMAGE_GENERATION_LEVELS as readonly string[]).includes(raw)
    ? (raw as ImageGenerationLevel)
    : null;
}

/**
 * coord's rule for a repo-band key of this domain (`is_owner_name` in
 * qontinui-coord `ci_hosting_policy.rs`): no whitespace, exactly one `/`, a
 * non-empty owner and name. Checked here only so the console can say why a
 * write would be refused before sending it; coord is the authority.
 */
export function isOwnerName(key: string): boolean {
  if (/\s/.test(key)) return false;
  const slash = key.indexOf("/");
  if (slash <= 0 || slash === key.length - 1) return false;
  return !key.slice(slash + 1).includes("/");
}
