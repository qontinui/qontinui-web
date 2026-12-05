import { describe, it, expect } from "vitest";
import {
  resumeAccount,
  resumeBlockedReason,
  resumeFailureMessage,
  transcriptText,
  unknownDetailText,
  unknownReasonText,
  verdictLabel,
} from "./unfinished";
import type { UnfinishedSession, UnfinishedSessionsView } from "../types";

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

describe("resumeFailureMessage", () => {
  const url = "POST /api/v1/operations/unfinished-sessions/s/resume";
  const rejection = (status: number, body: unknown) =>
    new Error(
      `${url} failed: ${status} - ${typeof body === "string" ? body : JSON.stringify(body)}`
    );

  it("names the open state for coord's not-closed refusal (spread envelope)", () => {
    const msg = resumeFailureMessage(
      rejection(409, {
        error: "respawn_source_not_closed",
        message: "respawn_source_not_closed",
        reason: "the session this id resolves to is not closed",
        source_session_id: "x",
        source_state: "active",
      })
    );
    expect(msg).toContain("is still active");
    expect(msg).toContain("only a closed session can be resumed");
    expect(msg).not.toContain("{");
    expect(msg).not.toContain("failed: 409");
  });

  it("reads the refusal when the proxy kept it nested under detail", () => {
    const msg = resumeFailureMessage(
      rejection(409, {
        detail: { error: "respawn_source_not_closed", source_state: "idle" },
      })
    );
    expect(msg).toContain("is still idle");
  });

  it("says 'is not closed' when coord sends no state", () => {
    const msg = resumeFailureMessage(
      rejection(409, { error: "respawn_source_not_closed" })
    );
    expect(msg).toContain("is not closed");
  });

  it("does not claim not-closed for another 409 (drained device)", () => {
    const msg = resumeFailureMessage(
      rejection(409, {
        error: "device_drained",
        message: "the device is drained",
      })
    );
    expect(msg).not.toContain("only a closed session");
    expect(msg).not.toContain("failed: 409");
  });

  it("does not claim not-closed for the same code under another status", () => {
    const msg = resumeFailureMessage(
      rejection(400, { error: "respawn_source_not_closed" })
    );
    expect(msg).not.toContain("only a closed session");
  });

  it("passes a non-HTTP error through as its own message", () => {
    expect(resumeFailureMessage(new TypeError("Failed to fetch"))).toBe(
      "Failed to fetch"
    );
  });
});
