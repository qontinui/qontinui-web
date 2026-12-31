"use client";

/**
 * The two reads behind the "Can I trust 'done'?" tile and the
 * `/admin/coord/verification` drill-down, each failing on its own:
 *
 * 1. coord's metrics door (`verificationMetrics.ts` for the shape), and
 * 2. the refutation findings coord posts under `verification-refuted` — the
 *    metrics object counts refutations but does not name them, and the
 *    findings store is where each one is named and can be opened.
 *
 * A failure of (2) never blanks (1): the tile still shows the refuted COUNT
 * from the metrics door and says the list could not be read.
 *
 * Plan `2026-09-20-trust-calibration-and-independent-verification-coverage-are-measured-continuously`,
 * Phase 5.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchCoordFindings } from "@/lib/api/operations/coordFindings";
import { fetchVerificationMetrics } from "@/lib/api/operations/coordVerification";
import { pinned, type ProjectPin } from "@/services/http-client";
import {
  DEFAULT_METRICS_WINDOW,
  REFUTED_FINDING_TOPIC,
  couldNotLookReason,
  parseVerificationMetrics,
  readLastGood,
  writeLastGood,
  type VerificationMetrics,
} from "./verificationMetrics";

/** Refutations are rare by construction; one page is the window's worth. */
const REFUTED_FINDINGS_LIMIT = 100;

export type MetricsRead =
  | { status: "loading" }
  | { status: "error"; reason: string }
  | { status: "ok"; metrics: VerificationMetrics };

export interface RefutedFinding {
  finding_id: string;
  title?: string | null;
  body?: string | null;
  created_at?: string | null;
  topic?: string | null;
}

export type RefutedRead =
  | { status: "loading" }
  | { status: "error"; reason: string }
  | { status: "ok"; findings: RefutedFinding[]; truncated: boolean };

export interface VerificationMetricsState {
  read: MetricsRead;
  refuted: RefutedRead;
  /** `generated_at` of the last non-degraded answer this browser saw. */
  lastGood: string | null;
  reload: () => Promise<void>;
  /**
   * Re-read the metrics alone, quietly: the current answer stays on screen
   * until the new one arrives (no loading state, no refutation re-read). For
   * a change that moves one number — a recorded operator label moves the
   * agreement line's operator n. Stable across renders and always reads for
   * the project and window on screen NOW, so a caller that captured it before
   * a project switch cannot write the old project's answer. Quiet while it
   * reads, not when it fails: a failed re-read replaces the answer with
   * "could not look", because the number it was asked to refresh is no longer
   * known to be current.
   */
  rereadMetrics: () => Promise<void>;
}

export function useVerificationMetrics(
  tenantId: string | null,
  /** Hold every read while the project selection is still loading. */
  hold: boolean,
  windowParam: string = DEFAULT_METRICS_WINDOW,
  /**
   * The project list failed to load. Nothing can be read for a project that
   * cannot be named, so both reads become "could not look" with this reason
   * rather than a skeleton that never resolves.
   */
  tenantError: string | null = null,
  /** The project both reads must name, for a page that is not reading the
   *  selected one. Pass the same object while the project is the same. */
  pin?: ProjectPin
): VerificationMetricsState {
  const [read, setRead] = useState<MetricsRead>({ status: "loading" });
  const [refuted, setRefuted] = useState<RefutedRead>({ status: "loading" });
  const [lastGood, setLastGood] = useState<string | null>(null);
  // A later read supersedes an earlier one still in flight (tenant or window
  // switched mid-read): only the newest may write.
  const generation = useRef(0);
  // A later quiet re-read supersedes an earlier one; a full reload (which
  // bumps `generation`) supersedes both.
  const quietGeneration = useRef(0);
  // What `rereadMetrics` reads for: always the current render's inputs.
  const current = useRef({ tenantId, windowParam, hold, tenantError, pin });
  current.current = { tenantId, windowParam, hold, tenantError, pin };

  const reload = useCallback(async () => {
    const gen = ++generation.current;
    // A quiet re-read begun after this reload fetched is fresher than it: this
    // reload's metrics answer then yields (its refutation list still lands).
    const quietAtStart = quietGeneration.current;
    setRead({ status: "loading" });
    setRefuted({ status: "loading" });
    setLastGood(readLastGood(tenantId));

    const metricsP = fetchVerificationMetrics(windowParam, pinned(pin))
      .then((raw) => {
        const metrics = parseVerificationMetrics(raw);
        if (gen !== generation.current) return;
        if (quietAtStart !== quietGeneration.current) return;
        if (!metrics.degraded) {
          writeLastGood(tenantId, metrics.generated_at);
          setLastGood(metrics.generated_at);
        }
        setRead({ status: "ok", metrics });
      })
      .catch((err: unknown) => {
        if (gen !== generation.current) return;
        if (quietAtStart !== quietGeneration.current) return;
        setRead({ status: "error", reason: couldNotLookReason(err) });
      });

    const refutedP = fetchCoordFindings(
      { limit: REFUTED_FINDINGS_LIMIT, topic: REFUTED_FINDING_TOPIC },
      pinned(pin)
    )
      .then((raw) => {
        const body = (raw ?? {}) as {
          findings?: RefutedFinding[] | null;
          unavailable?: string | null;
          count?: number | null;
          limit?: number | null;
        };
        if (gen !== generation.current) return;
        if (body.unavailable || !Array.isArray(body.findings)) {
          setRefuted({
            status: "error",
            reason:
              body.unavailable ?? "the findings store answered without a list",
          });
          return;
        }
        setRefuted({
          status: "ok",
          findings: body.findings,
          // The proxy's envelope carries `count` and coord's clamped `limit`,
          // not a truncation flag: a full page means rows past it may exist.
          truncated:
            body.findings.length >=
            (typeof body.limit === "number" && body.limit > 0
              ? body.limit
              : REFUTED_FINDINGS_LIMIT),
        });
      })
      .catch((err: unknown) => {
        if (gen !== generation.current) return;
        setRefuted({ status: "error", reason: couldNotLookReason(err) });
      });

    await Promise.all([metricsP, refutedP]);
  }, [tenantId, windowParam, pin]);

  const rereadMetrics = useCallback(async () => {
    const {
      tenantId: tid,
      windowParam: win,
      hold: held,
      tenantError: te,
      pin: to,
    } = current.current;
    // Nothing to read for (or a read is already pending its project).
    if (held || te !== null) return;
    const gen = generation.current;
    const quiet = ++quietGeneration.current;
    const stale = () =>
      gen !== generation.current || quiet !== quietGeneration.current;
    try {
      const metrics = parseVerificationMetrics(
        await fetchVerificationMetrics(win, pinned(to))
      );
      if (stale()) return;
      if (!metrics.degraded) {
        writeLastGood(tid, metrics.generated_at);
        setLastGood(metrics.generated_at);
      }
      setRead({ status: "ok", metrics });
    } catch (err: unknown) {
      if (stale()) return;
      setRead({ status: "error", reason: couldNotLookReason(err) });
    }
  }, []);

  useEffect(() => {
    if (tenantError !== null) {
      ++generation.current;
      const reason = `the list of projects couldn’t be loaded, so there is no project to read for (${tenantError})`;
      setLastGood(null);
      setRead({ status: "error", reason });
      setRefuted({ status: "error", reason });
      return;
    }
    if (hold) return;
    void reload();
  }, [hold, reload, tenantError]);

  return { read, refuted, lastGood, reload, rereadMetrics };
}
