/** Made-up pages of coord's ledger, as the read of one session answers them. */

import { looksOf, type Look } from "../_lib/decisionRecord";
import { decisionId, minutesAgo, sessionId } from "./activity";

export const DEVICE = "d0000000-0000-4000-8000-000000000001";
export const OTHER_DEVICE = "d0000000-0000-4000-8000-000000000002";

type Wire = Record<string, unknown>;

/** One decision about session 1: a finish that was carried out, unless `over` says otherwise. */
export function wireDecision(n: number, over: Wire = {}): Wire {
  const { evidence, ...fields } = over;
  const row: Wire = {
    intervention_id: decisionId(n),
    claude_code_session_id: sessionId(1),
    session_id: null,
    observed_at: minutesAgo(n),
    stop_class: "E",
    mapped_class: "E",
    verb: "finish+close",
    mode: "live",
    executed: true,
    recorded_by_device_id: DEVICE,
    evidence: {
      plain_reason:
        "Both changes are in the product, and nothing else was open.",
      class_rationale: "E: both pull requests landed, read back on main.",
      prs: ["example/shop#12", "example/shop#14 (draft)", "tools#3"],
      worktrees: ["/work/trees/7/shop", "D:\\trees\\7\\docs"],
      owed_items: [
        {
          item: "pull request 12",
          state: "landed",
          basis: "merged, and the tree holds it",
          proof: { door: "git", read_at: minutesAgo(n), verdict: "landed" },
        },
        {
          item: "the nightly run",
          state: "watched",
          proof: "a gate waits for it",
        },
      ],
      ...(evidence as Wire | undefined),
    },
    ...fields,
  };
  return { ...row, history: [row], history_len: 1, history_truncated: false };
}

/**
 * The decision after somebody added a row to it: you, from no computer, or the
 * daily check, from its own. Coord then shows the newest row.
 */
export function withLaterRow(decision: Wire, device: string | null): Wire {
  const { history, history_len: _, history_truncated: __, ...row } = decision;
  const later = { ...row, recorded_by_device_id: device };
  return {
    ...later,
    history: [...(history as Wire[]), later],
    history_len: 2,
    history_truncated: false,
  };
}

export function wirePage(decisions: Wire[]): Wire {
  return {
    ok: true,
    interventions: decisions,
    total_matching: decisions.length,
    truncated: false,
    limit: 50,
    offset: 0,
  };
}

/** Decision 1 as the page reads it from the ledger. */
export function lookOf(over: Wire = {}): Look {
  const [look] = looksOf(wirePage([wireDecision(1, over)])) ?? [];
  if (look === undefined) throw new Error("the made-up record was not read");
  return look;
}
