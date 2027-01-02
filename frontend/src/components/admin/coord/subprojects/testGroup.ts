/** A group of sessions for tests, as coord answers it. */

import { daysAgo } from "@/components/admin/coord/plan-progress/testData";
import type {
  SubprojectDetailResponse,
  SubprojectDetailSummary,
  SubprojectMemberGate,
  SubprojectMemberPr,
  SubprojectMemberSession,
  SubprojectMemberUnit,
  SubprojectReason,
  SubprojectVerdict,
} from "@/lib/api/operations/coordSubprojects";

export const GROUP_ID = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
export const FIRST_SESSION = "dede6a19-0000-4000-8000-000000000001";

export function member(
  more: Partial<SubprojectMemberSession> = {}
): SubprojectMemberSession {
  return {
    agent_session_id: FIRST_SESSION,
    coord_session_id: null,
    allocation_agent_id: null,
    pending: false,
    name: "gallant-straw-chipmunk",
    device_id: null,
    device_name: "spaceship",
    liveness: "closed",
    session_status: "finished",
    finish_reason: null,
    first_seen: daysAgo(37),
    last_seen: daysAgo(12),
    closed_at: daysAgo(12),
    joined_via: "root",
    via_ref: null,
    added_at: daysAgo(37),
    ...more,
  };
}

/** A session that one of the gates started and that has not reported. */
export function start(
  added_at: string,
  more: Partial<SubprojectMemberSession> = {}
): SubprojectMemberSession {
  return member({
    agent_session_id: null,
    coord_session_id: "c-1",
    pending: true,
    name: null,
    device_name: null,
    liveness: "live",
    session_status: null,
    first_seen: null,
    last_seen: null,
    closed_at: null,
    joined_via: "gate_continuation",
    added_at,
    ...more,
  });
}

/** A plan of the group. */
export function unit(
  slug: string,
  more: Partial<SubprojectMemberUnit> = {}
): SubprojectMemberUnit {
  return {
    work_unit_id: `unit-of-${slug}`,
    slug,
    title: null,
    status: "in_progress",
    project_state_class: "waiting_on_gate",
    phases_remaining: [2, 4],
    joined_via: "auto_attach",
    ...more,
  };
}

export function gateOfGroup(
  more: Partial<SubprojectMemberGate> = {}
): SubprojectMemberGate {
  return {
    gate_id: "132fc978-0000-4000-8000-000000000001",
    phase_name: "Phase 5 resume",
    predicate_kind: "pr_merged",
    verdict: "open",
    attribution: "proven",
    registered_by_session: FIRST_SESSION,
    mover: { state: "watched", summary: "open; run_skill is armed" },
    continuation_state: "never_dispatched",
    ...more,
  };
}

export function pullRequest(
  number: number,
  more: Partial<SubprojectMemberPr> = {}
): SubprojectMemberPr {
  return {
    repo: "qontinui/qontinui-coord",
    number,
    state: "merged",
    author_agent_session_id: FIRST_SESSION,
    url: null,
    ...more,
  };
}

export function because(
  kind: string,
  summary: string,
  more: Partial<SubprojectReason> = {}
): SubprojectReason {
  return { kind, summary, refs: [], detail: null, ...more };
}

/** What coord says of a part that it could not read. */
export const unreadPart = (source: string) => ({
  source,
  state: "could_not_read",
  as_of: null,
  error: '{"deadline": "of JSON"}',
});

interface GroupParts extends Partial<
  Omit<SubprojectDetailResponse, "subproject" | "verdict">
> {
  subproject?: Partial<SubprojectDetailSummary>;
  verdict?: Partial<SubprojectVerdict>;
}

/** One finished session, nothing else, and nobody gave it a name. */
export function group({
  subproject,
  verdict,
  ...more
}: GroupParts = {}): SubprojectDetailResponse {
  return {
    subproject: {
      id: GROUP_ID,
      slug: "gallant-straw-chipmunk",
      title: "gallant-straw-chipmunk",
      title_source: "root_session",
      goal: null,
      origin: "operator_prompt",
      status: "open",
      merged_into: null,
      root_agent_session_id: FIRST_SESSION,
      created_at: daysAgo(37),
      updated_at: daysAgo(12),
      closed_at: null,
      headline: "stalled",
      top_reason: null,
      reasons_count: 0,
      sessions: { live: 0, total: 1 },
      work_units: { total: 0, open: 0 },
      last_activity_at: daysAgo(12),
      verdict_as_of: daysAgo(0),
      next_steps_note: null,
      next_steps_note_by: null,
      next_steps_note_at: null,
      ...subproject,
    },
    verdict: {
      headline: "stalled",
      reasons: [],
      sources: [],
      as_of: daysAgo(0),
      ...verdict,
    },
    next_steps: [],
    sessions: [member()],
    work_units: [],
    gates: [],
    prs: [],
    history: [],
    ...more,
  };
}
