import { describe, it, expect } from "vitest";
import {
  resumeAccount,
  resumeBlockedReason,
  resumeNotClosedMessage,
  transcriptText,
  unknownDetailText,
  unknownReasonText,
  verdictLabel,
} from "./unfinished";
import type {
  UnfinishedSession,
  UnfinishedSessionsView,
} from "@/lib/api/operations/unfinished";

const row = (over: Partial<UnfinishedSession> = {}): UnfinishedSession => ({
  claude_session_id: "c",
  coord_session_id: "s",
  device_id: "d",
  hostname: "h",
  account_label: ".claude-x",
  config_dir: null,
  working_dir: null,
  worktree_path: null,
  work_unit_slug: null,
  last_acted_at: null,
  closed_at: null,
  liveness: "process_gone",
  liveness_basis: "census",
  transcript: { coord_warm_bytes: 0, coord_cold: false },
  last_resume_attempt_at: null,
  resume_verdict: null,
  ...over,
});

describe("unfinished helpers", () => {
  it("blocks resume only when the device is unrecorded", () => {
    expect(resumeBlockedReason(row())).toBeNull();
    expect(resumeBlockedReason(row({ device_id: null }))).toMatch(/device/);
  });
  it("blocks resume unless the process is shown gone", () => {
    expect(resumeBlockedReason(row({ liveness: "unknown" }))).toMatch(
      /not shown gone/
    );
  });
  it("sends the config-dir basename as the account, never a display label", () => {
    expect(resumeAccount(row())).toBe(".claude-x");
    expect(
      resumeAccount(
        row({ account_label: "gmail", config_dir: "/home/u/.claude-gmail/" })
      )
    ).toBe(".claude-gmail");
    expect(
      resumeAccount(row({ account_label: "unknown", config_dir: null }))
    ).toBeNull();
    expect(
      resumeBlockedReason(row({ account_label: "gmail", config_dir: null }))
    ).toMatch(/account/);
  });
  it("a null verdict reads as never swept, not as a verdict", () => {
    expect(verdictLabel(null)).toBe("not swept yet");
    expect(verdictLabel("A")).toBe("A");
  });
  it("names coord's reason for UNKNOWN", () => {
    const v = (reason: string | null): UnfinishedSessionsView => ({
      state: "unknown",
      reason,
      detail: null,
      sessions: null,
      truncated: false,
    });
    expect(unknownReasonText(v("schema_migration_pending"))).toMatch(
      /migrated/
    );
    expect(unknownReasonText(v("candidate_query_failed"))).toMatch(
      /query for closed sessions failed/
    );
    expect(unknownReasonText(v(null))).toMatch(/no reason/);
  });
  it("passes coord's detail through, and a blank one is absent", () => {
    const v = (detail: string | null): UnfinishedSessionsView => ({
      state: "unknown",
      reason: "census_unreadable",
      detail,
      sessions: null,
      truncated: false,
    });
    expect(unknownDetailText(v(" pool timed out "))).toBe("pool timed out");
    expect(unknownDetailText(v("  "))).toBeNull();
    expect(unknownDetailText(v(null))).toBeNull();
  });
  it("an absent transcript block is unknown", () => {
    expect(transcriptText(row({ transcript: null }))).toBe(
      "transcript unknown"
    );
  });
});

describe("resumeNotClosedMessage", () => {
  const url = "POST /api/v1/operations/unfinished-sessions/s/resume";
  const rejection = (status: number, body: unknown) =>
    new Error(`${url} failed: ${status} - ${JSON.stringify(body)}`);
  // The body the browser receives: coord's dict spread into the web envelope,
  // whose `message` falls back to the `error` code.
  const wire = (over: Record<string, unknown>) => ({
    reason: "the session this id resolves to is not closed",
    error: "respawn_source_not_closed",
    message: "respawn_source_not_closed",
    timestamp: 1,
    path: "http://x/api/v1/operations/unfinished-sessions/s/resume",
    ...over,
  });

  it("names the resolved session and its state", () => {
    expect(
      resumeNotClosedMessage(
        rejection(
          409,
          wire({
            source_session_id: "0123abcd-0000-0000-0000-000000000000",
            source_state: "active",
          })
        )
      )
    ).toBe(
      "Coord refused the resume: coord session 0123abcd is still active, and " +
        "only a closed session can be resumed. Close that session first, or " +
        "wait for it to close (marking it finished does not close it)."
    );
  });

  it("words the states coord can refuse", () => {
    const msg = (state: string) =>
      resumeNotClosedMessage(rejection(409, wire({ source_state: state })));
    expect(msg("pending_resolution")).toContain("is still pending resolution");
    expect(msg("expected")).toContain("was expected but never started");
    expect(msg("stale")).toContain("is stale but not closed");
    expect(msg("<b>odd</b>")).toContain("is not closed");
  });

  it("reads the refusal when the proxy kept it nested under detail", () => {
    expect(
      resumeNotClosedMessage(
        rejection(409, {
          detail: { error: "respawn_source_not_closed", source_state: "idle" },
        })
      )
    ).toContain("the session this row resolves to is still idle");
  });

  it("is null for coord's drained-device 409 as it arrives", () => {
    expect(
      resumeNotClosedMessage(
        rejection(409, {
          reason: "device is drained",
          hint: "pass override_drain",
          error: "device_drained",
          message: "device_drained",
        })
      )
    ).toBeNull();
  });

  it("is null for the same code under another status", () => {
    expect(
      resumeNotClosedMessage(
        rejection(400, { error: "respawn_source_not_closed" })
      )
    ).toBeNull();
  });

  it("is null for a non-HTTP error", () => {
    expect(resumeNotClosedMessage(new TypeError("Failed to fetch"))).toBeNull();
  });
});
