/**
 * What a round found in a tab, in plain words. The states and the reason codes
 * come from `close-finished-sessions.py` and `nudge-stopped-sessions.py` in
 * qontinui-claude-config; what each one means is read from there, not from its name.
 */

/** Each reads well alone and after a number: "33 counted as working". */
const STATES = new Map([
  ["STOPPED", "stopped"],
  // The scripts also say BUSY when they cannot be sure that a tab is at rest.
  ["BUSY", "counted as working"],
  ["FINISHED", "finished"],
  ["EXITED-FINISHED", "finished and ended"],
  ["CUSTODY", "finished, left for you to close"],
  ["UNKNOWN", "could not be read"],
  ["HELD", "left alone for now"],
  ["STUCK", "unchanged after three messages"],
  ["COMPLETE", "done, but not marked finished"],
  ["NO-TASK", "without a task"],
  ["LIMITED", "stopped by the usage limit"],
  ["SELF", "running the round itself"],
  ["SHELL", "without a known session"],
  ["EXITED", "ended, but not marked finished"],
  ["CONTRADICTED", "marked finished, but in doubt"],
  ["CLOSEOUT", "finished by its own word only"],
  ["FOOTER-FINISHED", "finished by its own word only"],
  ["ACTIVE", "not finished"],
  ["FOOTER-ONLY", "not finished"],
  ["REVIVED", "marked finished, then went on"],
]);

const ONLY_SAYS_FINISHED =
  "Its last message says that it is finished, but it is not marked finished.";
const RECORDS_DISAGREE =
  "It is marked finished in its tab, but the records do not say so.";
const MESSAGE_DISAGREES =
  "It is marked finished, but its last message says otherwise.";
const WENT_ON = "It was marked finished and then went on working.";
const SAME_SECOND =
  "Something reached it in the same second in which it was marked finished.";
const MARKED_TWICE = "It is marked finished, and its last message says so too.";
const ALL_DONE =
  "Its last message says that all is done, but it is not marked finished.";

const REASONS = new Map([
  ["active.no_marker", "It has not said that it is finished."],
  ["active.unanswered_prompt", "What was last written to it got no reply."],
  ["active.work_remains_phrase", "Its last message says that work is left."],

  ["busy.idle_floor", "It was active shortly before the round."],
  ["busy.nested_claude", "Another Claude runs inside it."],
  [
    "busy.no_process_table",
    "It could not be checked whether something runs in it.",
  ],
  ["busy.output_moving", "Its screen was still changing."],
  [
    "busy.output_unsampled",
    "It could not be checked whether its screen was still changing.",
  ],
  ["busy.pending_tool", "A step that it started has no result yet."],
  ["busy.prompt_not_found", "Its input line could not be read."],
  [
    "busy.prompt_text",
    "Unsent text stands in its input line, or a dialog is open.",
  ],
  ["busy.runner_veto", "The runner does not confirm that it is at rest."],
  ["busy.running_turn", "Its screen shows that it is working."],
  ["busy.screen_unreadable", "Its screen could not be read."],
  ["busy.tool_shell", "A command is running in it."],
  ["busy.wait_loop", "A command in it is waiting and will not end by itself."],

  ["closeout.phrase_no_marker", ONLY_SAYS_FINISHED],
  ["footer_finished.footer_final_state", ONLY_SAYS_FINISHED],
  ["complete.unmarked", ALL_DONE],
  ["stopped.complete_include", ALL_DONE],

  ["contradicted.coord_status", RECORDS_DISAGREE],
  ["finish_stranded.coord_status", RECORDS_DISAGREE],
  ["contradicted.phrase_veto", MESSAGE_DISAGREES],
  ["finish_stranded.phrase_veto", MESSAGE_DISAGREES],
  [
    "contradicted.nudged_to_reconcile",
    "It is marked finished, but its own record speaks against that.",
  ],

  [
    "custody.not_clean_worktree",
    "It is not proven that its folder holds no unsaved work.",
  ],
  [
    "custody.runner_halves",
    "The runner does not confirm that all its work is saved and followed up.",
  ],

  [
    "delivery.withheld_attended_mode",
    "No message sent: you may be working in it.",
  ],
  [
    "delivery.withheld_unframed_prompt",
    "A message would have looked as if you had typed it, so none was sent.",
  ],

  ["exited.claude_gone", "Claude has ended in its tab."],
  ["exited.pane_gone", "The program in its tab has ended."],

  ["finished.coord_closeout_phrase", MARKED_TWICE],
  ["finished.coord_footer_state", MARKED_TWICE],
  [
    "finished.coord_status_untimed",
    "It is marked finished, but without a time.",
  ],
  ["finished.runner_marker", "It is marked finished."],
  [
    "finished.signal_read",
    "It is marked finished, and has not been started again since.",
  ],
  [
    "footer_only.compliance_footer",
    "Its last message does not say that it is finished.",
  ],
  ["unrecorded.coord_status", "The records do not say that it is finished."],

  ["held.awaiting_gate", "It waits for a gate."],
  ["held.class_b", "It waits for a decision from you."],
  ["held.class_e", "The last look found nothing left to do."],
  ["held.coord_finished", "It is marked finished."],
  ["held.runner_finished", "It is marked finished."],
  [
    "held.finish_stranded",
    "It was marked finished, but it is not certain that this still holds.",
  ],
  [
    "held.no_progress",
    "The last message changed nothing, so it gets no new one for now.",
  ],
  ["held.runner_decides", "The runner keeps messages out of this tab."],
  ["held.waiting_human", "It waits for an answer from you."],

  ["limited.menu_open", "The menu about the usage limit is open."],
  [
    "limited.menu_open_left_to_triage",
    "The menu about the usage limit is open, so it gets no message.",
  ],
  ["limited.not_reset", "The usage limit still applies."],
  [
    "limited.reset_passed",
    "The usage limit that stopped it no longer applies.",
  ],
  [
    "limited.reset_unreadable",
    "It could not be read when the usage limit ends.",
  ],
  ["limited.transcript_unreadable", "Its conversation could not be read."],
  ["limited.usage_limit", "The usage limit of its account stopped it."],

  ["no_task.builtin_only", "Nobody has given it a task yet."],

  [
    "revived.coord_finished_no_closeout",
    "It is marked finished, but its last message does not say so.",
  ],
  [
    "revived.reopened_after_finish",
    "It was marked finished and then started again.",
  ],
  ["revived.worked_after_finish", WENT_ON],
  ["finish_stranded.kept_working", WENT_ON],
  ["revived.in_band_turn", SAME_SECOND],
  ["finish_stranded.in_band", SAME_SECOND],

  ["self.own_terminal", "The round ran in this tab."],
  ["shell.no_session", "No session is known in this tab."],

  [
    "stopped.finish_in_reply_not_coord",
    "It says that it is finished, but it is not marked finished.",
  ],
  ["stopped.gate_closed", "The gate it waited for is no longer open."],
  [
    "stopped.hold_expired",
    "The last message changed nothing, and the wait after it is over.",
  ],
  [
    "stopped.pr_changed",
    "A pull request it named has changed since the last message.",
  ],
  [
    "stopped.progress_since_nudge",
    "It worked after the last message, then stopped again.",
  ],
  [
    "stuck.no_progress_strikes",
    "Three or more messages in a row changed nothing. It needs you.",
  ],

  ["unknown.foreign_process", "Another program runs in its tab."],
  [
    "unknown.pid_absent",
    "The program of its tab was not found on the computer.",
  ],
  [
    "unknown.session_mismatch",
    "Another session runs in the tab than the one on record.",
  ],
  ["unknown.transcript_missing", "Its conversation was not found."],
  [
    "unknown.untimed_mark",
    "It is marked finished, but it is not known since when.",
  ],
]);

export function stateWords(state: string): string {
  return STATES.get(state) ?? "in another state";
}

/** Each sentence once; a code that has none is left out. */
export function reasonSentences(codes: readonly string[]): string[] {
  return [...new Set(codes.flatMap((code) => REASONS.get(code) ?? []))];
}

/** What has no words here, as it was recorded: for an opened row only. */
export function withoutWords(
  state: string,
  codes: readonly string[]
): string[] {
  return [
    ...(STATES.has(state) ? [] : [state]),
    ...codes.filter((code) => !REASONS.has(code)),
  ];
}

/**
 * How many tabs were in which state, the largest number first. States that read
 * the same are one.
 */
export function stateCounts(
  states: Record<string, number>
): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const [state, n] of Object.entries(states)) {
    const words = stateWords(state);
    counts.set(words, (counts.get(words) ?? 0) + n);
  }
  return [...counts].sort(([a, n], [b, m]) => m - n || a.localeCompare(b));
}
