/**
 * spawnModel — the pure half of the spawn modal: the wire contract of
 * `POST /agents/spawn`, the account-roster model and the constants both the
 * modal and its roster hook read.
 *
 * Split out of `SpawnModal.tsx` (plan
 * `2026-10-04-web-coord-operator-pages-are-monolith-components-with-hand-typed-urls`
 * Phase 4) so the contract has a module of its own with no React in it.
 * `SpawnModal.test.ts` pins it directly.
 */

import type { ClaudeAccountRow } from "@/lib/api/operations/agents";
import {
  describePlanStatus,
  isTerminalPlanStatus,
} from "@/components/admin/coord/planStatus";

/**
 * Starting instructions for a session on one plan. The title is text somebody
 * wrote: it goes into the form's editable field and nowhere else.
 */
export function planInstructions(plan: {
  slug: string;
  title?: string | null;
  status?: string | null;
  /** What to do with it, where the page knows more than its status. */
  opening?: string;
}): string {
  const title = (plan.title ?? "").trim();
  const names = [`Plan: ${plan.slug}`, ...(title ? [`Title: ${title}`] : [])];
  return [
    plan.opening ??
      (isTerminalPlanStatus(plan.status)
        ? `This plan is marked “${describePlanStatus(plan.status).label}”. Check on the current main branch what it delivered, and say what is missing. Finish only that.`
        : "Implement this plan. Read it in the plan library first, and check that it still fits the current main branch."),
    "",
    ...names,
  ].join("\n");
}

/** What the status of a plan says to look at first. */
const LOOK_FIRST: Readonly<Record<string, string>> = {
  in_progress:
    "This plan is marked in progress. Find out first what is already built, and whether another session works on it.",
  blocked:
    "This plan is marked blocked. Read why first, and check whether that still holds.",
  draft:
    "This plan is a draft that nobody is recorded to have checked. Check it against the current code before you build.",
};

/** {@link planInstructions}, and what its status says to look at first. */
export function startInstructions(
  plan: Parameters<typeof planInstructions>[0]
): string {
  const first = LOOK_FIRST[plan.status ?? ""];
  return [planInstructions(plan), ...(first ? ["", first] : [])].join("\n");
}

/**
 * Canonical repo slug list. Mirrors the set coord uses for
 * `declared_overlap_paths` repo scoping. Operators can still
 * declare repos that aren't in this list by typing them into the
 * "other repos" field — we union both before submit.
 */
export const KNOWN_REPOS = [
  "qontinui-web",
  "qontinui-runner",
  "qontinui-coord",
  "qontinui-schemas",
  "qontinui-mobile",
  "qontinui-ui-bridge",
  "qontinui-dev-notes",
] as const;

/** The sentinel the account `Select` carries for "no pin".
 *
 *  It is NOT sent: `buildSpawnRequestBody` receives `""` for this state and
 *  omits the key. Radix `SelectItem` rejects `value=""` outright (it reserves
 *  the empty string for "clear the selection"), so the no-pin choice needs a
 *  value of its own rather than the natural one. */
export const ACCOUNT_AUTO = "__machine_chooses__";

/** Device ids reach this component in two spellings — coord's hyphenated
 *  uuid from the roster, and whatever the operator typed, which `UUID_RE`
 *  also accepts in simple 32-hex form. Comparing them raw would silently
 *  filter the account roster down to nothing for a perfectly valid id. */
function normalizeDeviceId(value: string): string {
  return value.trim().toLowerCase().replace(/-/g, "");
}

export function filterAccountsForDevice(
  accounts: ClaudeAccountRow[],
  deviceId: string
): ClaudeAccountRow[] {
  const wanted = normalizeDeviceId(deviceId);
  if (wanted === "") return [];
  return accounts.filter((a) => normalizeDeviceId(a.device_id) === wanted);
}

/** What the modal can honestly say about the account roster right now.
 *
 *  The whole point of this type is that "coord has no accounts for this
 *  machine" and "we could not read the roster" are DIFFERENT answers with
 *  different fixes, and rendering them identically is the defect this
 *  mirrors from the device roster (`useSpawnRoster`). `ready` is the only
 *  state that may offer accounts to pin; every other state must SAY which
 *  one it is. */
export type AccountRosterState =
  | { kind: "loading"; message: string }
  | { kind: "no-device"; message: string }
  | { kind: "fault"; message: string }
  | { kind: "unknown"; message: string }
  | { kind: "empty"; message: string }
  | { kind: "ready"; accounts: ClaudeAccountRow[] };

export function deriveAccountRoster(input: {
  loading: boolean;
  /** Non-null when the fetch failed, returned a non-2xx, or came back in a
   *  shape this surface cannot read. */
  fault: string | null;
  tableProvisioned: boolean | null | undefined;
  /** Whether a device is picked at all — the roster is per-machine. */
  deviceChosen: boolean;
  /** How many rows the tenant-wide roster carried, so "no accounts anywhere"
   *  and "none for THIS machine" can be told apart. */
  tenantRosterSize: number;
  deviceAccounts: ClaudeAccountRow[];
}): AccountRosterState {
  if (input.loading) {
    return { kind: "loading", message: "Loading the accounts…" };
  }
  if (input.fault !== null) {
    return {
      kind: "fault",
      message:
        `The Claude accounts could not be read: ${input.fault} ` +
        "You can still start: the computer then chooses, and which account " +
        "it takes is unknown here.",
    };
  }
  if (!input.deviceChosen) {
    return {
      kind: "no-device",
      message:
        "The computer that gets the session chooses the account. Choose a " +
        "computer above to choose the account yourself.",
    };
  }
  // Rows in hand are rows in hand. `table_provisioned` is load-bearing ONLY
  // for interpreting an EMPTY list, so it is checked below this rather than
  // above it: coord serves the flag as null on any build predating its own
  // read route's flags, and gating `ready` on it would throw a roster we
  // just successfully read on the floor and then call it unreadable.
  if (input.deviceAccounts.length > 0) {
    return { kind: "ready", accounts: input.deviceAccounts };
  }
  // Nothing for this machine. NOW the flag decides whether that is an
  // ANSWER or an unknown: `true` is the only value that licenses reading an
  // empty list as "nothing has reported". `false` (coord has no table) and
  // null/absent (coord did not say) are both unknown, and defaulting either
  // to `true` would assert provisioning nobody observed.
  //
  // A non-empty TENANT roster is its own proof that the table exists and
  // outranks a flag claiming otherwise — rows cannot come from a table that
  // is not there.
  if (input.tableProvisioned !== true && input.tenantRosterSize === 0) {
    return {
      kind: "unknown",
      message:
        (input.tableProvisioned === false
          ? "Accounts are not recorded on this server, "
          : "The server did not say whether accounts are recorded, ") +
        "so which accounts this computer has is unknown. You can still " +
        "start: the computer then chooses.",
    };
  }
  return {
    kind: "empty",
    message:
      input.tenantRosterSize === 0
        ? "No computer has reported its Claude accounts yet. They report " +
          "about every 10 minutes, so one that just started is not here yet."
        : "This computer has not reported its Claude accounts yet.",
  };
}

const SELECTION_MODE_LABELS: Record<string, string> = {
  least_usage: "the one of its accounts that is used least",
  manual: "the account pinned in its own settings",
};

/** The *"this machine will use: &lt;mode&gt;"* line.
 *
 *  `known: false` is a first-class answer. `account_selection_mode` is
 *  `#[serde(default)]` on coord's row and null on any deployment whose
 *  columns predate `coord_claude_acct_usage_02`, so the honest rendering of
 *  a missing mode is "unknown" — printing the `least_usage` default would
 *  state a machine-global behaviour we did not observe. */
export function describeSelectionMode(
  deviceAccounts: ClaudeAccountRow[],
  columnsProvisioned: boolean | null | undefined,
  /** Why the roster looks the way it does. Without it this function sees
   *  only an empty array and cannot tell "the machine reported no mode"
   *  from "we never got to ask" — and it would then state a CAUSE it did
   *  not observe, which is the same class of lie as printing the
   *  `least_usage` default. Defaults to `ready`, the only state in which an
   *  empty array really does mean the machine said nothing. */
  rosterKind: AccountRosterState["kind"] = "ready"
): { known: boolean; text: string } {
  const declared = Array.from(
    new Set(
      deviceAccounts
        .map((a) => a.account_selection_mode)
        .filter(
          (m): m is string => typeof m === "string" && m.trim().length > 0
        )
        .map((m) => m.trim())
    )
  );
  const [only] = declared;
  if (declared.length === 1 && only !== undefined) {
    return { known: true, text: SELECTION_MODE_LABELS[only] ?? only };
  }
  if (declared.length > 1) {
    // Rows of different vintages can disagree (the ingest upserts and never
    // deletes). Picking the first would silently resolve a contradiction.
    return {
      known: false,
      text: `unknown: this computer reported different rules (${declared.join(", ")}).`,
    };
  }
  const cause =
    rosterKind === "loading"
      ? "unknown: the accounts have not been read yet."
      : rosterKind === "fault"
        ? "unknown: the accounts could not be read."
        : rosterKind === "no-device"
          ? "unknown until a computer is chosen."
          : rosterKind === "unknown"
            ? "unknown: whether this computer ever reported its accounts is not known."
            : columnsProvisioned === false
              ? "unknown: this server does not record the rule."
              : "unknown: this computer has not reported its rule.";
  return {
    known: false,
    text: cause,
  };
}

/** Render a 0..1 utilization as a percentage, or `null` when there is no
 *  number to render. A missing utilization is unknown, not 0%. */
export function formatUtilization(
  value: number | null | undefined
): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return `${Math.round(value * 100)}%`;
}

/** An account row's weekly figure, or `null` when the probe read none.
 *
 *  A runner without the nullable-utilization change posts a placeholder
 *  (0 or 1) for a failed probe, marked by `error` with no reset time. An
 *  error that did carry a reset time (a 429) is a real reading. */
export function weeklyReading(row: {
  weekly_utilization?: number | null;
  weekly_resets_at?: string | null;
  error?: boolean | null;
}): number | null {
  if (row.error === true && row.weekly_resets_at == null) return null;
  return row.weekly_utilization ?? null;
}

// The number that follows `word`. A word followed by digits that are not a
// clear phase number (a year, a range, a sub-phase) still matches, without a
// captured number, so that no later number in the text is read instead. So does
// the plural ("Phases 4 and 5").
const numberAfter = (word: string) =>
  new RegExp(
    String.raw`\b${word}(?:s[\s_#:-]*\d|[\s_#:-]*(?:(\d{1,3})[a-z]?(?![a-z0-9]|[._]\d|\s*[-–—/]\s*(?:${word}\s*)?\d)|\d))`,
    "i"
  );
const PHASE_WORD_RE = numberAfter("phase");
const WAVE_WORD_RE = numberAfter("wave");
const PHASE_BARE_RE = /^(\d{1,3})[a-z]?(?:\.?$|\s*:(?!\d))/i;

/** Extract the `plan_phase` value coord will accept from the free-text
 *  Phase input.
 *
 *  The input is deliberately free text ("the plan owns phase
 *  nomenclature") but coord types the field `Option<u32>`. A phase number
 *  is one to three digits after "Phase", else after "Wave", else standing
 *  alone ("4", "4b", "4: rollout"). Anything else (a date, a range with a
 *  dash or slash like "Phase 4-5", a sub-phase like "Phase 4.2", a count)
 *  returns `undefined` so the caller OMITS the key: no number is better than
 *  a wrong one, and a string would 422.
 *
 *  Keep in step with the mobile app's `spawnBody.ts`, which reads neither
 *  "Wave" nor the plural. */
export function parsePlanPhase(phase: string): number | undefined {
  const digits = (PHASE_WORD_RE.exec(phase) ??
    WAVE_WORD_RE.exec(phase) ??
    PHASE_BARE_RE.exec(phase.trim()))?.[1];
  return digits === undefined ? undefined : Number(digits);
}

/** Build the `POST /agents/spawn` body.
 *
 *  Extracted from `handleSubmit` purely to give the wire contract a test
 *  seam — this body must match coord's `SpawnRequest`
 *  (`agents_spawn.rs:86-104`), which axum extracts with
 *  `Json(req): Json<SpawnRequest>`, i.e. strict serde, so a mismatch is a
 *  hard 422 BEFORE any handler logic runs. This modal previously sent
 *  `device_id` (a key coord does not read, leaving the REQUIRED
 *  `target_device_id` absent), `repos` as bare strings, and `plan_phase`
 *  as free text, so every submit 422'd. Do not "simplify" these back:
 *    - target_device_id: `Option<Uuid>` since coord#2403. OMITTED — never
 *                        `""`, which is not a Uuid and 422s — for an
 *                        automatic spawn; present, it is a checked pin.
 *    - required_capabilities: `Vec<String>`, omitted when empty.
 *    - override_drain:   sent ONLY with a named device. Coord 400s it
 *                        without one (`override_drain_requires_target`), and
 *                        a coord-placed device is never knowingly drained.
 *    - repos:            Vec<AllocateRepoSpec> = [{ repo, parent_sha? }],
 *                        NOT string[]
 *    - plan_phase:       Option<u32>, so a non-numeric phase must be
 *                        OMITTED rather than sent as a string
 *
 *  Stage 4a of plan `2026-07-28-coord-post-plan-slug-surfaces-rename`
 *  moved this writer from `plan_slug` to `work_unit_slug`. Coord's
 *  `SpawnRequest` opened the dual-accept window in Stage 2
 *  (`#[serde(alias = "plan_slug")]`, coord#1332, serving since
 *  `651c4e78`). Send exactly ONE of the two spellings, never both:
 *  serde's derive treats an alias as the SAME field, so a body carrying
 *  `plan_slug` AND `work_unit_slug` is rejected outright as a
 *  `duplicate field` error rather than resolved last-one-wins.
 *
 *  ⚠️ **Empty string is ABSENCE only if we omit the key — coord will not
 *  save us.** `work_unit_slug`, `intent` and `declared_overlap_paths` are
 *  `Option<…>` on `SpawnRequest`, so `""` deserializes as `Some("")`, not
 *  `None`. An empty slug then flows into `derive_intent`
 *  (`agents_spawn.rs:830-834`), which matches `Some(slug)` and synthesizes
 *  the literal intent `"plan:"`; into the prompt-injection audit as
 *  `trigger_text: "spawn for plan "`; and into `LaunchPayload.work_unit_slug`
 *  and on to the runner's session registration — manufacturing a phantom
 *  work-unit row on the plans page for a session that has no plan. So every
 *  optional is TRIMMED FIRST and then OMITTED when empty, exactly as
 *  `plan_phase` already was. */
export function buildSpawnRequestBody(input: {
  /** Optional — omitted from the body when blank (an unanchored spawn). */
  workUnitSlug?: string;
  /** Optional free text; only a clear phase number reaches the wire. */
  phase?: string;
  /** `""` (or blank) = automatic placement: the key is OMITTED and coord
   *  picks. Anything else is the pin. */
  deviceId: string;
  /** Optional — omitted from the body when empty. */
  requiredCapabilities?: string[];
  /** Override a KNOWN drain on the named device. Ignored — never sent — when
   *  no device is named. */
  overrideDrain?: boolean;
  repos: string[];
  /** Optional — omitted from the body when blank. */
  intent?: string;
  /** Optional — omitted from the body when empty. */
  declaredOverlapPaths?: string[];
  /** Optional Claude-account pin — the config-dir BASENAME
   *  (`.claude-gmail`), never a local path. Omitted from the body when
   *  absent or blank, which IS "let the machine choose": coord types it
   *  `Option<String>` with `#[serde(default)]`, so absence restores today's
   *  unchanged rotation, while `""` would deserialize as `Some("")` — a pin
   *  on an account no machine has. */
  account?: string;
  initialPrompt: string;
}): Record<string, unknown> {
  const planPhase = parsePlanPhase(input.phase ?? "");
  const workUnitSlug = (input.workUnitSlug ?? "").trim();
  const intent = (input.intent ?? "").trim();
  const overlapPaths = input.declaredOverlapPaths ?? [];
  const account = (input.account ?? "").trim();
  const deviceId = input.deviceId.trim();
  const capabilities = input.requiredCapabilities ?? [];
  return {
    // Omitted — never `""` — when the spawn is unanchored. See the
    // empty-string note above: `""` here manufactures a phantom plan.
    ...(workUnitSlug === "" ? {} : { work_unit_slug: workUnitSlug }),
    // Omitted entirely when the operator's free-text phase names no clear
    // phase number — the field is optional, and sending a string 422s.
    ...(planPhase === undefined ? {} : { plan_phase: planPhase }),
    // Omitted — never `""` — for automatic placement: coord places it.
    ...(deviceId === "" ? {} : { target_device_id: deviceId }),
    ...(capabilities.length === 0
      ? {}
      : { required_capabilities: capabilities }),
    // Only a NAMED device can have its drain overridden.
    ...(deviceId !== "" && input.overrideDrain === true
      ? { override_drain: true }
      : {}),
    // Omitted — never `""` — when the operator left the machine to choose.
    ...(account === "" ? {} : { account }),
    repos: input.repos.map((repo) => ({ repo })),
    ...(intent === "" ? {} : { intent }),
    ...(overlapPaths.length === 0
      ? {}
      : { declared_overlap_paths: overlapPaths }),
    initial_prompt: input.initialPrompt.trim(),
  };
}

/** Coord types `target_device_id` as `Uuid`, whose deserializer accepts the
 *  hyphenated form AND the simple 32-hex form — so a hyphens-only guard would
 *  reject input coord would happily take. */
export const UUID_RE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/i;

/** Exactly what coord requires — nothing more.
 *
 *  A non-empty `repos[]` and `initial_prompt` are the fields
 *  `POST /agents/spawn` rejects the body without; `target_device_id` has
 *  been optional since coord#2403 (blank = automatic placement). Slug / phase / intent / overlap paths are
 *  all `Option<…>` there, so requiring them here was a frontend
 *  invention that made "run this prompt on that machine" inexpressible
 *  without inventing a plan to carry it.
 *
 *  The device predicate is "blank OR a valid uuid", NOT "anything": coord
 *  types a present `target_device_id` as `Uuid`, so a typed non-uuid is a
 *  422 either way — catching it here is strictly cheaper.
 *
 *  The body guard is the ONE frontend-invented predicate here, and it is
 *  deliberate: it costs a single click on the rows that earn it and nothing
 *  at all on every other spawn. It gates the button rather than the request
 *  — coord would accept this body — because the point is that the operator
 *  reads what the session will have to do, not that the spawn is refused. */
export function canSubmitSpawn(input: {
  submitting: boolean;
  /** No device named — coord places the session. */
  automatic: boolean;
  deviceIdValid: boolean;
  repoCount: number;
  initialPrompt: string;
  /** No body guard on this spawn, or the operator acknowledged it. */
  bodyCleared: boolean;
}): boolean {
  return (
    !input.submitting &&
    (input.automatic || input.deviceIdValid) &&
    input.repoCount > 0 &&
    input.initialPrompt.trim().length > 0 &&
    input.bodyCleared
  );
}
