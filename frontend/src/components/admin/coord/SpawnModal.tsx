"use client";

/**
 * SpawnModal: the form that starts a session (`POST /agents/spawn`).
 *
 * The operator answers three questions: what the session does, in which
 * repositories, and on which computer. The rest is folded under "More
 * options", whose own line names every option that is set, so nothing that is
 * sent stays out of sight. coord requires only the instructions and one
 * repository; `buildSpawnRequestBody` (`spawnModel.ts`) owns the request and
 * says what each absent field means.
 *
 *   - **With a plan** (`planSlug`) the session is tied to that work unit.
 *     Without one the key is omitted, never sent as `""`.
 *   - **`instructions`** is text the opening page writes for the operator. It
 *     is put into the editable field once, when the form opens, and is never
 *     used for anything else: much of it was written by agents. It chooses no
 *     repository, computer or account.
 *   - **`namedRepos`** is offered behind a press, never selected by itself.
 *   - **No computer chosen** means coord picks one. A chosen one is checked and
 *     refused when it cannot take the session, never swapped.
 *   - **The account** defaults to the computer's own rule; the key is then
 *     omitted.
 *
 * ## The missing-plan guard (plan `2026-09-02-bodyless-work-units-…`, Phase 3)
 *
 * When `workUnit` says the plan has no document, or that none could be found,
 * the form says so, asks for one tick, and fills in "write the plan first".
 * That text wins over the caller's: "implement this plan" sent at a plan
 * nobody wrote is the incident the guard exists for. It is not a block, and a
 * caller that passes no `workUnit` never sees it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ChevronDown, ChevronRight, Play } from "lucide-react";
// The guard's PREDICATE and its COPY are shared with `/plans`' row action, so
// the two entry points cannot answer "does this deserve a confirm?"
// differently. Only the layout below is this file's.
import {
  describeHasBody,
  deriveSpawnBodyConfirm,
  seedSpawnPrompt,
  type SpawnBodySubject,
} from "@/components/admin/coord/planBodySignal";
import type { CoordPlanRow } from "@/components/admin/coord/planStatus";
import {
  DevicePicker,
  findRosterDevice,
  pickableDevices,
} from "@/components/operations/DevicePicker";
import {
  describeSpawnPlacement,
  describeSpawnRefusal,
  outcomeUnknownRefusal,
  parseRequiredCapabilities,
  type SpawnRefusal,
} from "@/components/admin/coord/spawnPlacement";
import {
  ACCOUNT_AUTO,
  KNOWN_REPOS,
  UUID_RE,
  buildSpawnRequestBody,
  canSubmitSpawn,
  formatUtilization,
  parsePlanPhase,
  weeklyReading,
} from "@/components/admin/coord/spawnModel";
import { useSpawnRoster } from "@/components/admin/coord/useSpawnRoster";
import { spawnAgent } from "@/lib/api/operations/agents";
import { withoutWebPage } from "@/lib/errors/web-page-body";

export interface SpawnModalProps {
  /** Whether the modal is open. */
  open: boolean;
  /** Called when the user dismisses the modal. */
  onClose: () => void;
  /**
   * Work-unit slug to anchor the spawn to, set by the parent page row.
   *
   * OPTIONAL: the "New session" entry point opens the modal with no plan
   * seeded, which is a supported (unanchored) spawn — coord requires only
   * a device, one repo and a prompt.
   */
  planSlug?: string;
  /**
   * The anchored work unit's row, for the body guard and the seeded prompt.
   *
   * `planSlug` above stays the anchor that reaches the wire; this carries only
   * what the guard reads plus the title it puts in the seeded prompt. Optional
   * by design: absent changes nothing at all (see the module doc), so an
   * unanchored spawn simply omits it.
   */
  workUnit?: SpawnBodySubject & Pick<CoordPlanRow, "title">;
  /** Plan phase pre-seed; the user can override before submitting. */
  initialPhase?: string;
  /** Starting instructions to put in the editable field when the form opens.
   *  The operator reads and changes them; nothing is sent before Start. */
  instructions?: string;
  /** Repositories the plan names, offered behind a "Select these" press. */
  namedRepos?: readonly string[];
  /** Called after a successful spawn with the coord response body. */
  onSuccess?: (agent: { agent_id?: string; [k: string]: unknown }) => void;
}

const NO_REPOS: readonly string[] = [];

/** "May have started" in this form's words; every other refusal as derived. */
function inFormWords(refusal: SpawnRefusal): SpawnRefusal {
  if (refusal.kind !== "outcome_unknown") return refusal;
  return {
    ...refusal,
    headline: "The session may or may not have started",
    remedy:
      "Look under Sessions before you press Start again, or you may get two.",
  };
}

export function SpawnModal({
  open,
  onClose,
  planSlug = "",
  workUnit,
  initialPhase,
  instructions = "",
  namedRepos = NO_REPOS,
  onSuccess,
}: SpawnModalProps) {
  /** Without a plan is a normal state: coord's column is nullable. */
  const anchored = planSlug.trim().length > 0;

  /** Whether this spawn needs a confirm first, and on which arm — `null` for
   *  every case that must behave exactly as it always did. An unanchored
   *  spawn is anchored to no work unit, so there is nothing to guard. */
  const bodyConfirm = useMemo(
    () => (anchored ? deriveSpawnBodyConfirm(workUnit) : null),
    [anchored, workUnit]
  );
  /** What the instructions field opens with. */
  const openingText =
    bodyConfirm === null
      ? instructions
      : seedSpawnPrompt(bodyConfirm.risk, {
          slug: planSlug.trim(),
          ...(workUnit?.title === undefined ? {} : { title: workUnit.title }),
        });
  /** The registry's own chip for this row's verdict, reused verbatim so the
   *  modal and `/plans` cannot describe the same work unit differently.
   *  `null` only in the cases {@link bodyConfirm} is null too. */
  const bodyMarker = useMemo(
    () =>
      bodyConfirm === null
        ? null
        : describeHasBody(workUnit?.has_body, workUnit?.body_unknown_reason),
    [bodyConfirm, workUnit?.has_body, workUnit?.body_unknown_reason]
  );

  const [phase, setPhase] = useState(initialPhase ?? "");
  const [deviceId, setDeviceId] = useState("");
  const [selectedRepos, setSelectedRepos] = useState<string[]>([]);
  const [otherRepos, setOtherRepos] = useState("");
  const [intent, setIntent] = useState("");
  const [overlapPaths, setOverlapPaths] = useState("");
  const [initialPrompt, setInitialPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  /** The last refusal, derived by `describeSpawnRefusal` so each coord code
   *  reads as what happened and what to do — never a raw `HTTP 409: {…}`. */
  const [refusal, setRefusal] = useState<SpawnRefusal | null>(null);
  /** The trimmed device id the REFUSED request was sent for (`""` for an
   *  automatic spawn). The drain override is offered — and sent — only while
   *  this still equals the device on screen, so a response that lands after
   *  the operator switched devices can never override a drain on a machine
   *  nobody was told is drained. */
  const [refusalDevice, setRefusalDevice] = useState("");
  /** Free-text `required_capabilities`. */
  const [capabilities, setCapabilities] = useState("");
  /** Has the operator acknowledged the body guard? Only consulted when
   *  {@link bodyConfirm} is non-null, so it never gates a spawn that was
   *  never flagged. */
  const [bodyAcknowledged, setBodyAcknowledged] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  /** The text the field opened with, to tell whether it was changed. */
  const [openedWith, setOpenedWith] = useState("");

  /** The typed value, normalized the same way the wire body normalizes it. */
  const deviceIdValue = deviceId.trim();
  /** A roster pick is a uuid by construction; a TYPED one is not. Guard here
   *  so an obviously-bad id costs a hint rather than a round trip to a 422. */
  const deviceIdValid = UUID_RE.test(deviceIdValue);
  const {
    devices,
    devicesLoading,
    devicesError,
    manualDevice,
    setManualDevice,
    unreadableAccountRows,
    columnsProvisioned,
    accountRoster,
    selectionMode,
    account,
    setAccount,
    accountPin,
    pinnedRow,
    deviceHeadlineName,
    resetRoster,
  } = useSpawnRoster(open, deviceIdValue);

  // Every opening starts a fresh form, and ONLY an opening does: the page
  // behind may re-render with a newer title or text while the operator types,
  // and that must not wipe the form. Hence the ref.
  const opening = useRef({ phase: "", text: "" });
  useEffect(() => {
    opening.current = { phase: initialPhase ?? "", text: openingText };
  });
  useEffect(() => {
    if (!open) return;
    setPhase(opening.current.phase);
    setDeviceId("");
    resetRoster();
    setSelectedRepos([]);
    setOtherRepos("");
    setIntent("");
    setOverlapPaths("");
    setCapabilities("");
    setInitialPrompt(opening.current.text);
    setOpenedWith(opening.current.text);
    setBodyAcknowledged(false);
    setMoreOpen(false);
    setRefusal(null);
    setSubmitting(false);
  }, [open, resetRoster]);

  const toggleRepo = useCallback((repo: string) => {
    setSelectedRepos((prev) =>
      prev.includes(repo) ? prev.filter((r) => r !== repo) : [...prev, repo]
    );
  }, []);

  const allRepos = useMemo(() => {
    const extras = otherRepos
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return Array.from(new Set([...selectedRepos, ...extras]));
  }, [selectedRepos, otherRepos]);

  const parsedOverlapPaths = useMemo(
    () =>
      overlapPaths
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
    [overlapPaths]
  );

  /** No device named = coord places the session. The DEFAULT. */
  const automatic = deviceIdValue === "";
  const parsedCapabilities = useMemo(
    () => parseRequiredCapabilities(capabilities),
    [capabilities]
  );

  /** A refusal is about what was sent. Changing the device — including back
   *  to automatic — or the capability list drops it, and with it any offer
   *  to override that device's drain. */
  useEffect(() => {
    setRefusal(null);
  }, [deviceIdValue, capabilities]);

  /** The computer as the operator knows it; its id only when it has no name. */
  const computerName = useCallback(
    (id: string) => findRosterDevice(devices, id)?.hostname || id,
    [devices]
  );

  const unselectedNamed = namedRepos.filter((r) => !allRepos.includes(r));
  const selectNamed = () => {
    const known = unselectedNamed.filter((r) =>
      (KNOWN_REPOS as readonly string[]).includes(r)
    );
    const others = unselectedNamed.filter((r) => !known.includes(r));
    setSelectedRepos((was) => [...was, ...known]);
    if (others.length > 0) {
      setOtherRepos((was) =>
        [was.trim(), ...others].filter(Boolean).join(", ")
      );
    }
  };

  /** Everything that still keeps Start disabled, in the form's own order. */
  const needed = [
    ...(bodyConfirm !== null && !bodyAcknowledged
      ? ["your tick at the plan document notice"]
      : []),
    ...(initialPrompt.trim() === "" ? ["instructions"] : []),
    ...(allRepos.length === 0 ? ["a repository"] : []),
    ...(!automatic && !deviceIdValid ? ["a valid computer id"] : []),
  ];
  /** Set options of the closed fold: nothing that is sent stays unseen. */
  const setOptions = [
    ...(anchored && phase.trim() !== ""
      ? [
          parsePlanPhase(phase) === undefined
            ? `phase “${phase.trim()}” names no single phase, so it is not sent`
            : `phase ${parsePlanPhase(phase)}`,
        ]
      : []),
    ...(intent.trim() !== "" ? [`description “${intent.trim()}”`] : []),
    ...(parsedCapabilities.length > 0
      ? [`must have ${parsedCapabilities.join(", ")}`]
      : []),
    ...(parsedOverlapPaths.length > 0
      ? [
          `${parsedOverlapPaths.length} file${parsedOverlapPaths.length === 1 ? "" : "s"} named`,
        ]
      : []),
  ];
  const touched =
    initialPrompt !== openedWith ||
    allRepos.length > 0 ||
    !automatic ||
    phase !== (initialPhase ?? "") ||
    intent !== "" ||
    capabilities !== "" ||
    overlapPaths !== "";
  /** A stray press outside or Escape must not throw the operator's work away. */
  const keepWhenTouched = (e: Event) => {
    if (touched || submitting) e.preventDefault();
  };

  const canSubmit = canSubmitSpawn({
    submitting,
    automatic,
    deviceIdValid,
    repoCount: allRepos.length,
    initialPrompt,
    bodyCleared: bodyConfirm === null || bodyAcknowledged,
  });

  const handleSubmit = useCallback(
    /** `overrideFor` — the device whose drain the operator chose to
     *  override. Honoured only when it is still the device being sent. */
    async (overrideFor?: string) => {
      setRefusal(null);
      setSubmitting(true);
      const sentDevice = deviceId.trim();
      const pinned = sentDevice !== "";
      const overrideDrain = pinned && overrideFor === sentDevice;
      try {
        // Shape is dictated by coord's `SpawnRequest` and pinned by
        // `SpawnModal.test.ts` — see `buildSpawnRequestBody` in `spawnModel.ts`.
        const body = buildSpawnRequestBody({
          workUnitSlug: planSlug,
          phase,
          deviceId,
          requiredCapabilities: parsedCapabilities,
          overrideDrain,
          repos: allRepos,
          intent,
          declaredOverlapPaths: parsedOverlapPaths,
          account: accountPin,
          initialPrompt,
        });
        /** No readable answer came back from a request that may have been
         *  acted on: say so, never "failed" — a blind retry could make two. */
        const outcomeUnknown = (detail: string) => {
          const derived = inFormWords(outcomeUnknownRefusal(detail));
          setRefusalDevice(sentDevice);
          setRefusal(derived);
          toast.error(derived.headline);
        };
        let res: Response;
        try {
          // Never retried past the handler — see `spawnAgent`.
          res = await spawnAgent(body);
        } catch (e) {
          outcomeUnknown(e instanceof Error ? e.message : String(e));
          return;
        }
        if (!res.ok) {
          let text = "";
          try {
            text = withoutWebPage(await res.text());
          } catch {
            // An unreadable refusal body still has a status to go on.
          }
          const derived = inFormWords(
            describeSpawnRefusal(res.status, text, {
              pinned,
              deviceName: pinned ? deviceHeadlineName(sentDevice) : "",
              deviceId: sentDevice,
            })
          );
          setRefusal(derived);
          setRefusalDevice(sentDevice);
          toast.error(derived.headline);
          return;
        }
        let result: {
          agent_id?: string;
          target_device_id?: string;
          placed_by?: string;
          [k: string]: unknown;
        };
        try {
          result = (await res.json()) as typeof result;
        } catch (e) {
          // A 2xx IS coord accepting the spawn — but with no readable body we
          // cannot say where it went, or even confirm it.
          outcomeUnknown(
            `coord answered HTTP ${res.status} but the body could not be read (${
              e instanceof Error ? e.message : String(e)
            })`
          );
          return;
        }
        // Where it went and who chose it: "coord placed it" and "your pin"
        // are different spawns, and the operator should never have to guess.
        const placement = describeSpawnPlacement(
          result,
          computerName,
          parsedCapabilities.length > 0
        );
        // "Requested", not "started": coord accepted it, the computer still
        // has to open it.
        const summary =
          `Session requested${anchored ? ` for ${planSlug}` : ""} ${placement.text}. ` +
          (accountPin === ""
            ? "The computer chooses the Claude account."
            : `Claude account: ${accountPin}.`);
        const where = {
          description: (
            <Link href="/sessions" className="underline underline-offset-2">
              See it under Sessions
            </Link>
          ),
        };
        // Capabilities sent to a coord that ignored them is not a plain
        // success: the session may be on a machine that lacks them.
        if (placement.capabilitiesUnchecked) {
          toast.warning(summary, where);
        } else {
          toast.success(summary, where);
        }
        onSuccess?.(result);
        onClose();
      } finally {
        setSubmitting(false);
      }
    },
    [
      planSlug,
      anchored,
      phase,
      deviceId,
      computerName,
      deviceHeadlineName,
      parsedCapabilities,
      allRepos,
      intent,
      parsedOverlapPaths,
      accountPin,
      initialPrompt,
      onSuccess,
      onClose,
    ]
  );

  return (
    // Not while a request runs: its answer would close whatever form is open then.
    <Dialog open={open} onOpenChange={(o) => !o && !submitting && onClose()}>
      <DialogContent
        className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-3 p-4 sm:max-w-2xl sm:p-6"
        data-testid="coord-spawn-modal"
        onInteractOutside={keepWhenTouched}
        onEscapeKeyDown={keepWhenTouched}
      >
        <DialogHeader className="pr-6 text-left">
          <DialogTitle>Start a session</DialogTitle>
        </DialogHeader>

        <div className="-mx-1 min-w-0 space-y-4 overflow-y-auto overflow-x-hidden px-1">
          <DialogDescription>
            An AI agent follows your instructions on one of your computers. It
            starts when you press Start, and is then listed under{" "}
            <Link
              href="/sessions"
              target="_blank"
              className="underline underline-offset-2"
            >
              Sessions
            </Link>
            .
          </DialogDescription>

          {anchored ? (
            <div className="space-y-1.5">
              <Label htmlFor="spawn-plan-slug">Plan</Label>
              <Input
                id="spawn-plan-slug"
                value={planSlug}
                title={planSlug}
                readOnly
                disabled
                className="font-mono text-xs"
                data-testid="coord-spawn-plan-slug"
              />
            </div>
          ) : (
            <p
              className="text-xs text-muted-foreground"
              data-testid="coord-spawn-unanchored-notice"
            >
              This session is not tied to a plan.
            </p>
          )}

          {bodyConfirm && (
            /* The hue comes from the shared chip, so an unknown cannot borrow
               the colour of a proven absence. */
            <div
              className="space-y-2 rounded-md border border-border bg-muted/40 p-2"
              data-testid="coord-spawn-body-confirm"
              data-risk={bodyConfirm.risk}
              role="status"
              aria-live="polite"
            >
              <div className="flex flex-wrap items-center gap-2">
                {bodyMarker && (
                  <span
                    data-testid={`${bodyMarker.testId}-spawn`}
                    title={bodyMarker.title}
                    className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] leading-none ${bodyMarker.className}`}
                  >
                    {bodyMarker.label}
                  </span>
                )}
                <span
                  className="text-xs font-medium text-foreground"
                  data-testid={bodyConfirm.testId}
                >
                  {bodyConfirm.headline}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {bodyConfirm.detail}
              </p>
              <label
                htmlFor="spawn-body-ack"
                className="flex cursor-pointer items-start gap-2 text-xs text-foreground"
              >
                <Checkbox
                  id="spawn-body-ack"
                  checked={bodyAcknowledged}
                  onCheckedChange={(v) => setBodyAcknowledged(v === true)}
                  data-testid="coord-spawn-body-ack"
                />
                <span>{bodyConfirm.acknowledge}</span>
              </label>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="spawn-prompt">Instructions</Label>
            <Textarea
              id="spawn-prompt"
              rows={6}
              value={initialPrompt}
              onChange={(e) => setInitialPrompt(e.target.value)}
              placeholder="What should the session do, and when is it done?"
              className="field-sizing-fixed max-h-[60vh] resize-y"
              aria-describedby={
                openedWith !== "" ? "spawn-prompt-note" : undefined
              }
              data-testid="coord-spawn-initial-prompt"
            />
            {openedWith !== "" && (
              <p
                id="spawn-prompt-note"
                className="text-xs text-muted-foreground"
                data-testid="coord-spawn-prompt-seed-notice"
              >
                {bodyConfirm?.promptNote ??
                  "Filled in for you, and agents may have written parts of it. Read it, and change it as you need."}
              </p>
            )}
          </div>

          <div
            className="space-y-1.5"
            role="group"
            aria-labelledby="spawn-repos-label"
          >
            <Label id="spawn-repos-label">Repositories</Label>
            <p
              className="text-xs text-muted-foreground"
              data-testid="coord-spawn-repos-rationale"
            >
              At least one. The session works in its own copy of each.
            </p>
            {unselectedNamed.length > 0 && (
              <p
                className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
                data-testid="coord-spawn-named-repos"
              >
                The plan names {unselectedNamed.join(", ")}.{" "}
                <button
                  type="button"
                  className="text-foreground underline underline-offset-2"
                  onClick={selectNamed}
                  data-testid="coord-spawn-select-named"
                >
                  Select {unselectedNamed.length === 1 ? "it" : "these"}
                </button>
              </p>
            )}
            <div
              className="grid grid-cols-1 gap-x-2 gap-y-1.5 rounded-md border border-border p-2 min-[400px]:grid-cols-2 sm:grid-cols-3"
              data-testid="coord-spawn-repos"
            >
              {KNOWN_REPOS.map((repo) => {
                const id = `spawn-repo-${repo}`;
                return (
                  <label
                    key={repo}
                    htmlFor={id}
                    className="flex cursor-pointer items-center gap-2 text-sm"
                  >
                    <Checkbox
                      id={id}
                      checked={selectedRepos.includes(repo)}
                      onCheckedChange={() => toggleRepo(repo)}
                      data-testid={`coord-spawn-repo-${repo}`}
                    />
                    <span className="font-mono text-xs">{repo}</span>
                  </label>
                );
              })}
            </div>
            <Input
              value={otherRepos}
              onChange={(e) => setOtherRepos(e.target.value)}
              placeholder="Others, separated by commas"
              aria-label="Other repositories"
              className="text-xs"
              data-testid="coord-spawn-other-repos"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="spawn-device">Computer</Label>
            {devicesLoading ? (
              // Not a Skeleton: <Label htmlFor="spawn-device"> needs a real
              // labelable control in EVERY branch, and a <div> cannot be one.
              <Input
                id="spawn-device"
                disabled
                placeholder="Reading the computers…"
                className="font-mono text-xs"
                data-testid="coord-spawn-device-loading"
              />
            ) : manualDevice ? (
              <Input
                id="spawn-device"
                data-testid="coord-spawn-device-input"
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
                disabled={submitting}
                placeholder="empty = automatic, or the computer's id"
                className="font-mono text-xs"
                spellCheck={false}
                aria-invalid={deviceIdValue.length > 0 && !deviceIdValid}
                aria-describedby={
                  devicesError ? "spawn-device-notice" : undefined
                }
              />
            ) : (
              <DevicePicker
                id="spawn-device"
                devices={devices}
                value={deviceId}
                onChange={setDeviceId}
                disabled={submitting}
                placeholder="Automatic"
                data-testid="coord-spawn-device-select"
                aria-describedby={
                  devicesError ? "spawn-device-notice" : undefined
                }
              />
            )}
            {devicesError && (
              <p
                id="spawn-device-notice"
                role="status"
                aria-live="polite"
                className={
                  devicesError.kind === "fault"
                    ? "text-xs text-destructive"
                    : "text-xs text-muted-foreground"
                }
                data-testid="coord-spawn-device-notice"
              >
                {devicesError.message}
              </p>
            )}
            {manualDevice && deviceIdValue.length > 0 && !deviceIdValid && (
              <p
                className="text-xs text-destructive"
                data-testid="coord-spawn-device-invalid"
              >
                This is not a computer id. It looks like
                00000000-0000-0000-0000-000000000000.
              </p>
            )}
            {/* Only offer the return trip when there is something to return
                to: switching back to a zero-item Select is the dead end this
                change exists to remove. */}
            {!devicesLoading &&
              (!manualDevice || pickableDevices(devices).shown.length > 0) && (
                <button
                  type="button"
                  className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  data-testid="coord-spawn-device-toggle"
                  disabled={submitting}
                  onClick={() => {
                    setManualDevice((v) => !v);
                    setDeviceId("");
                  }}
                >
                  {manualDevice
                    ? `Choose from the list (${pickableDevices(devices).shown.length})`
                    : "Enter an id instead"}
                </button>
              )}
            <p
              className="text-xs text-muted-foreground"
              data-testid="coord-spawn-placement-mode"
              data-placement={automatic ? "automatic" : "pin"}
              role="status"
              aria-live="polite"
            >
              {automatic ? (
                "One of your computers that is on and has room is picked for you."
              ) : (
                <>
                  Only on{" "}
                  <span className="text-foreground">
                    {deviceIdValid
                      ? computerName(deviceIdValue)
                      : deviceIdValue}
                  </span>
                  : if it cannot take the session, nothing starts and you are
                  told why.{" "}
                  <button
                    type="button"
                    className="underline underline-offset-2 hover:text-foreground"
                    data-testid="coord-spawn-device-automatic"
                    disabled={submitting}
                    onClick={() => setDeviceId("")}
                  >
                    Back to automatic
                  </button>
                </>
              )}
            </p>
            {/* Whose quota is spent: in view even while the fold is closed. */}
            <p
              className="text-xs text-muted-foreground"
              data-testid="coord-spawn-account-summary"
            >
              Claude account:{" "}
              <span className="text-foreground">
                {accountPin === "" ? "chosen by the computer" : accountPin}
              </span>
            </p>
            {/* Flagged accounts stay SELECTABLE on purpose: `exhausted` and
                `stale` are observations, and a stale row's `exhausted:false`
                is exactly as out of date as its `exhausted:true`. Disabling
                a choice on a snapshot that stopped updating would be a
                stronger claim than the data supports — so the operator is
                warned, not overruled. */}
            {pinnedRow &&
              (pinnedRow.exhausted === true || pinnedRow.stale === true) && (
                <p
                  className="text-xs text-destructive"
                  data-testid="coord-spawn-account-pin-warning"
                >
                  {pinnedRow.exhausted === true
                    ? `${pinnedRow.account_label} has reported that its limit is used up, so the session may not be able to work.`
                    : `${pinnedRow.account_label} has stopped reporting: its numbers are the last known ones.`}
                </p>
              )}
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-ml-2 px-2"
                aria-expanded={moreOpen}
                aria-controls="spawn-more"
                onClick={() => setMoreOpen((was) => !was)}
                data-testid="coord-spawn-more"
              >
                {moreOpen ? (
                  <ChevronDown className="size-3.5" aria-hidden />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden />
                )}
                More options
              </Button>
              {!moreOpen && setOptions.length > 0 && (
                <span
                  className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
                  data-testid="coord-spawn-set-options"
                >
                  Set: {setOptions.join(" · ")}
                </span>
              )}
            </div>
            <div id="spawn-more" hidden={!moreOpen} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="spawn-account">Claude account</Label>

                {/* An unknown rule is said, never shown as the default one. With no
                computer chosen there is no rule to state. */}
                {accountRoster.kind !== "no-device" && (
                  <p
                    id="spawn-account-mode"
                    className={
                      selectionMode.known
                        ? "text-xs text-muted-foreground"
                        : "text-xs text-foreground"
                    }
                    data-testid="coord-spawn-account-mode"
                  >
                    {selectionMode.known
                      ? `If you choose none, this computer takes ${selectionMode.text}.`
                      : `If you choose none, which one this computer takes is ${selectionMode.text}`}
                  </p>
                )}

                {accountRoster.kind === "ready" ? (
                  <ul
                    className="divide-y divide-border rounded-md border border-border"
                    data-testid="coord-spawn-account-roster"
                  >
                    {accountRoster.accounts.map((a) => {
                      const weekly = formatUtilization(weeklyReading(a));
                      const session = formatUtilization(a.session_utilization);
                      return (
                        <li
                          key={a.account_label}
                          className="flex flex-wrap items-center gap-x-2 gap-y-1 p-2 text-xs"
                          data-testid={`coord-spawn-account-row-${a.account_label}`}
                        >
                          <span className="font-mono">{a.account_label}</span>
                          {a.is_active === true && (
                            <span className="font-medium text-foreground">
                              in use now
                            </span>
                          )}
                          {typeof a.is_active !== "boolean" && (
                            <span className="text-muted-foreground">
                              in use: unknown
                            </span>
                          )}
                          {a.exhausted === true && (
                            <span className="text-destructive">
                              limit used up
                            </span>
                          )}
                          {a.stale === true && (
                            <span className="text-destructive">
                              stopped reporting, last known numbers
                            </span>
                          )}
                          {a.error === true && (
                            <span className="text-destructive">
                              could not be read
                            </span>
                          )}
                          <span className="text-muted-foreground">
                            week {weekly ?? "unknown"} · 5 hours{" "}
                            {session ?? "unknown"}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p
                    id="spawn-account-notice"
                    role="status"
                    aria-live="polite"
                    className={
                      accountRoster.kind === "fault"
                        ? "text-xs text-destructive"
                        : "text-xs text-muted-foreground"
                    }
                    data-testid="coord-spawn-account-notice"
                  >
                    {accountRoster.message}
                  </p>
                )}

                {unreadableAccountRows > 0 && (
                  <p
                    className="text-xs text-destructive"
                    data-testid="coord-spawn-account-unreadable"
                  >
                    {unreadableAccountRows} account
                    {unreadableAccountRows === 1 ? "" : "s"} could not be read,
                    so this list may not be complete.
                  </p>
                )}

                {columnsProvisioned === false &&
                  accountRoster.kind === "ready" && (
                    <p
                      className="text-xs text-muted-foreground"
                      data-testid="coord-spawn-account-columns-notice"
                    >
                      This server does not record which account is in use, or by
                      what rule one is chosen.
                    </p>
                  )}

                <Select value={account} onValueChange={setAccount}>
                  <SelectTrigger
                    id="spawn-account"
                    data-testid="coord-spawn-account-select"
                    aria-describedby={
                      accountRoster.kind === "ready"
                        ? "spawn-account-mode"
                        : accountRoster.kind === "no-device"
                          ? "spawn-account-notice"
                          : "spawn-account-mode spawn-account-notice"
                    }
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ACCOUNT_AUTO}>
                      Let the computer choose
                    </SelectItem>
                    {accountRoster.kind === "ready" &&
                      accountRoster.accounts.map((a) => (
                        <SelectItem
                          key={a.account_label}
                          value={a.account_label}
                          textValue={a.account_label}
                        >
                          <span className="font-mono text-xs">
                            {a.account_label}
                          </span>
                          {a.is_active === true && (
                            <span className="ml-2 text-xs text-muted-foreground">
                              (in use now)
                            </span>
                          )}
                          {a.exhausted === true && (
                            <span className="ml-2 text-xs text-muted-foreground">
                              (limit used up)
                            </span>
                          )}
                          {a.stale === true && (
                            <span className="ml-2 text-xs text-muted-foreground">
                              (stopped reporting)
                            </span>
                          )}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>

              {anchored && (
                <div className="space-y-1.5">
                  <Label htmlFor="spawn-plan-phase">Phase of the plan</Label>
                  <Input
                    id="spawn-plan-phase"
                    value={phase}
                    onChange={(e) => setPhase(e.target.value)}
                    placeholder="For example 4"
                    data-testid="coord-spawn-phase"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="spawn-intent">Short description</Label>
                <Input
                  id="spawn-intent"
                  value={intent}
                  onChange={(e) => setIntent(e.target.value)}
                  placeholder="One line, so that other sessions know what this one does"
                  data-testid="coord-spawn-intent"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="spawn-capabilities">
                  What the computer must have
                </Label>
                <Input
                  id="spawn-capabilities"
                  value={capabilities}
                  onChange={(e) => setCapabilities(e.target.value)}
                  disabled={submitting}
                  placeholder="For example os:linux, docker"
                  className="font-mono text-xs"
                  spellCheck={false}
                  data-testid="coord-spawn-capabilities"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="spawn-overlap">
                  Files it will change, one per line
                </Label>
                <Textarea
                  id="spawn-overlap"
                  rows={3}
                  value={overlapPaths}
                  onChange={(e) => setOverlapPaths(e.target.value)}
                  placeholder="frontend/src/app/page.tsx"
                  className="font-mono text-xs"
                  aria-describedby="spawn-overlap-note"
                  data-testid="coord-spawn-overlap-paths"
                />
                <p
                  id="spawn-overlap-note"
                  className="text-xs text-muted-foreground"
                >
                  Other sessions see this, so that two do not change the same
                  files.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-2">
          {refusal && (
            /* Above the buttons, outside the scrolling part: the press that
               caused it was there. */
            <div
              className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-2"
              data-testid="coord-spawn-refusal"
              data-refusal={refusal.kind}
              role="alert"
            >
              <p
                className="text-sm font-medium text-destructive"
                data-testid="coord-spawn-error"
              >
                {refusal.headline}
              </p>
              {refusal.detail && (
                <p
                  className="text-xs text-muted-foreground"
                  data-testid="coord-spawn-refusal-detail"
                >
                  {refusal.detail}
                </p>
              )}
              {refusal.remedy && (
                <p
                  className="text-xs text-foreground"
                  data-testid="coord-spawn-refusal-remedy"
                >
                  {refusal.remedy}
                  {refusal.kind === "outcome_unknown" && (
                    <>
                      {" "}
                      <Link
                        href="/sessions"
                        target="_blank"
                        className="underline underline-offset-2"
                      >
                        Open Sessions
                      </Link>
                    </>
                  )}
                </p>
              )}
              {/* Only for a drained device the operator NAMED — see
                  `SpawnRefusal.offerOverride` — and only while that device is
                  still the one on screen (`refusalDevice`), so a stale
                  refusal can never override a drain on another device or on
                  an automatic spawn. */}
              {refusal.offerOverride &&
                !automatic &&
                refusalDevice === deviceIdValue && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canSubmit}
                    onClick={() => void handleSubmit(refusalDevice)}
                    data-testid="coord-spawn-override-drain"
                  >
                    Start on this computer anyway
                  </Button>
                )}
            </div>
          )}
          <DialogFooter className="flex-row flex-wrap items-center justify-end">
            {needed.length > 0 && (
              <p
                className="basis-full text-xs text-muted-foreground sm:mr-auto sm:basis-0 sm:grow"
                data-testid="coord-spawn-needed"
              >
                Still needed: {needed.join(", ")}.
              </p>
            )}
            <Button
              variant="outline"
              onClick={onClose}
              disabled={submitting}
              data-testid="coord-spawn-cancel"
            >
              Cancel
            </Button>
            <Button
              onClick={() => void handleSubmit()}
              disabled={!canSubmit}
              data-testid="coord-spawn-submit"
            >
              <Play className="size-3.5" aria-hidden />
              {submitting ? "Starting…" : "Start"}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
