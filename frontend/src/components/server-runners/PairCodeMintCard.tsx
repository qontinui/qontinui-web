"use client";

/**
 * PairCodeMintCard — generate a single-use 5-minute pair code for a
 * runner.
 *
 * Phase 2a.2 of plan
 * `D:/qontinui-root/plans/2026-05-22-mtc-iter3-remediation-web-dashboard.md`.
 *
 * Sits on the Auth Tokens tab. The long-lived runner-token card that
 * used to sit below it was deleted: it called `/devices/tokens`, which
 * never existed, after `/runners/tokens` was retired with no replacement
 * (coord-issued device JWTs replaced it).
 *
 * Flow:
 * 1. Operator clicks "Generate one-time pair code".
 * 2. POST `/api/v1/devices/pair-codes` returns `{code, expiresAt}`.
 * 3. The code displays in a large monospace block with a countdown.
 * 4. Operator types the code into the runner's Settings → Backend Connection
 *    → Pair with a code.
 * 5. Runner POSTs to `/api/v1/devices/pair-codes/{code}/redeem` and
 *    receives a device JWT.
 *
 * After expiry or on a fresh click, the displayed code is replaced.
 */

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { Copy, Loader2, RefreshCw, Timer } from "lucide-react";
import { toast } from "sonner";
import { useOptionalTenant } from "@/contexts/tenant-context";
import { useRegisteredDevices } from "@/hooks/useRunners";
import { mintPairCode, type PairCodeMintResponse } from "@/lib/api/pair_codes";

interface State {
  status: "idle" | "minting" | "active" | "expired" | "error";
  mint: PairCodeMintResponse | null;
  errorMessage: string | null;
  /** The project the code was made for; the selection may change after. */
  project: string | null;
  /** The devices listed when it was made, or null when they were not read. */
  known: ReadonlySet<string> | null;
}

const IDLE: State = {
  status: "idle",
  mint: null,
  errorMessage: null,
  project: null,
  known: null,
};

function formatRemaining(seconds: number): string {
  if (seconds <= 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function PairCodeMintCard() {
  const [state, setState] = useState<State>(IDLE);
  // Polls while the card is open, so a runner that pairs shows up below.
  const { data: devices, error: devicesError } = useRegisteredDevices();
  const tenants = useOptionalTenant();
  const project =
    tenants?.tenants.find((t) => t.id === tenants.activeTenantId)?.name ?? null;
  const [now, setNow] = useState<number>(() => Date.now());

  // Tick the clock so the countdown re-renders every second while a
  // code is active. A single 1-Hz interval is cheap; we tear it down
  // on unmount + when the state moves out of `active`.
  useEffect(() => {
    if (state.status !== "active") return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [state.status]);

  const expiresAtMs = useMemo(() => {
    if (!state.mint) return null;
    const parsed = Date.parse(state.mint.expiresAt);
    return Number.isFinite(parsed) ? parsed : null;
  }, [state.mint]);

  const remainingSeconds = useMemo(() => {
    if (!expiresAtMs) return 0;
    return Math.max(0, Math.floor((expiresAtMs - now) / 1000));
  }, [expiresAtMs, now]);

  // Auto-flip to `expired` once the countdown reaches zero.
  useEffect(() => {
    if (state.status === "active" && remainingSeconds === 0) {
      setState((prev) => ({ ...prev, status: "expired" }));
    }
  }, [state.status, remainingSeconds]);

  const handleGenerate = async () => {
    const made: State = {
      ...IDLE,
      project,
      known: devices ? new Set(devices.map((d) => d.id)) : null,
    };
    setState({ ...made, status: "minting" });
    try {
      const mint = await mintPairCode();
      setState({ ...made, status: "active", mint });
      setNow(Date.now());
    } catch (err) {
      setState({
        ...made,
        status: "error",
        errorMessage:
          err instanceof Error ? err.message : "The code could not be made.",
      });
    }
  };

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success("Code copied");
    } catch {
      toast.error("The browser did not allow copying. Nothing was copied.");
    }
  };

  const { known } = state;
  const joined = known ? (devices ?? []).filter((d) => !known.has(d.id)) : [];
  const shownProject = state.mint ? state.project : project;

  return (
    <div className="max-w-2xl space-y-4">
      <section className="space-y-2">
        <h3 className="text-[14px] font-semibold text-foreground">
          The computer has a browser
        </h3>
        <p className="text-[14px] text-muted-foreground">
          Install the runner there and sign in. It needs no code.{" "}
          <Link href="/download" className="text-primary underline">
            Download the runner
          </Link>
        </p>
      </section>

      <section className="space-y-3 rounded-md border border-border bg-card/30 p-4">
        <h3 className="text-[14px] font-semibold text-foreground">
          The computer has no browser: pair it with a code
        </h3>
        <ol className="list-decimal space-y-1 pl-5 text-[14px] text-muted-foreground">
          <li>
            Open the runner on that computer and go to{" "}
            <span className="text-foreground">
              Settings → Backend Connection → Pair with a code
            </span>
            .
          </li>
          <li>Make a code here. It works once, for 5 minutes.</li>
          <li>Type it there and press Pair.</li>
        </ol>
        {shownProject && (
          <p className="text-xs text-muted-foreground">
            The computer joins the project{" "}
            <span className="text-foreground">{shownProject}</span>.
          </p>
        )}
        <Button
          onClick={() => void handleGenerate()}
          disabled={state.status === "minting"}
          size="sm"
          variant={state.status === "active" ? "outline" : "default"}
          data-testid="pair-code-generate-button"
        >
          {state.status === "minting" ? (
            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          ) : (
            state.mint && <RefreshCw className="mr-1.5 h-4 w-4" />
          )}
          {state.mint ? "Make a new code" : "Make a pair code"}
        </Button>

        {state.status === "error" && (
          <p className="text-[14px] text-destructive" role="alert">
            {state.errorMessage}
          </p>
        )}

        {state.mint && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <span className="sr-only">One-time pair code:</span>
              <span
                className={`select-all font-mono text-[32px] font-bold tracking-[0.2em] ${
                  state.status === "expired"
                    ? "text-muted-foreground line-through"
                    : "text-foreground"
                }`}
                data-testid="pair-code-value"
              >
                {state.mint.code}
              </span>
              {state.status === "active" && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void copyCode(state.mint!.code)}
                >
                  <Copy className="mr-1.5 h-4 w-4" />
                  Copy
                </Button>
              )}
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Timer className="h-3.5 w-3.5" aria-hidden />
                {state.status === "expired" ? (
                  "Expired"
                ) : (
                  <span>
                    Expires in{" "}
                    <span
                      className="font-mono text-foreground"
                      data-testid="pair-code-countdown"
                    >
                      {formatRemaining(remainingSeconds)}
                    </span>
                  </span>
                )}
              </span>
            </div>
            <p
              className="text-[14px] text-muted-foreground"
              role="status"
              data-testid="pair-code-result"
            >
              {joined.length > 0 ? (
                <span className="text-foreground">
                  New runner: {joined.map((d) => d.name || d.id).join(", ")}
                </span>
              ) : devicesError ? (
                "The list of runners could not be read, so this cannot say whether a new one has joined. Look under Devices."
              ) : (
                `${known ? "No new runner yet. " : ""}A runner that was paired before shows its state under Devices.`
              )}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
