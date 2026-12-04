/**
 * Synthetic objectives reads in the route's full shape (`ObjectivesRead`,
 * `objectives-api.ts`) for the `objective-checkpoints` tests. Every name and
 * date is invented.
 */

import type {
  CheckpointResultRead,
  MetricRead,
  ObjectivesRead,
  SourceRead,
} from "@/app/(app)/overview/_lib/objectives-api";

const OK: SourceRead = {
  status: "ok",
  reason: null,
  affected: [],
  details: {},
};

export function checkpoint(
  over: Partial<CheckpointResultRead> = {}
): CheckpointResultRead {
  return {
    id: "cp1",
    due: "2026-10-29",
    label: "Checkpoint 1",
    declared: true,
    window_closes_at: null,
    status: "awaiting",
    status_reason: null,
    report: null,
    history: [],
    criteria: [],
    tally: { met: 0, missed: 0, unknown: 0 },
    unresolved_results: [],
    ...over,
  };
}

export function metric(over: Partial<MetricRead> = {}): MetricRead {
  return {
    name: "review-scorecard",
    title: "Review scorecard",
    state: "authored",
    version: 1,
    updated_at: null,
    updated_by: null,
    overview_order: null,
    body: "",
    error: null,
    frontmatter_error: null,
    field_errors: {},
    frontmatter_warnings: [],
    metric: null,
    unit: null,
    baseline: null,
    baseline_text: null,
    baseline_as_of: null,
    target: null,
    target_text: null,
    ceiling: null,
    ceiling_text: null,
    floor: null,
    floor_text: null,
    direction: null,
    direction_text: null,
    serves: [],
    serves_unknown: [],
    serves_unchecked: [],
    report_topic: null,
    structured_reporting_since: null,
    source_query_type: "manual",
    checkpoints: [],
    checkpoints_text: null,
    checkpoint_list_complete: true,
    criteria: [],
    results: [],
    extra_fields: [],
    findings_read: "ok",
    checkpoint_results_read: "ok",
    checkpoint_results: [],
    criteria_latest: [],
    tally_latest: { met: 0, missed: 0, unknown: 0 },
    related_notes: [],
    unresolved_results: [],
    current_value: {
      status: "not_measured",
      source_query_type: "manual",
      reason: "Measured by hand; no automatic reading.",
    },
    ...over,
  };
}

export function objectives(over: Partial<ObjectivesRead> = {}): ObjectivesRead {
  return {
    tenant_id: "00000000-0000-0000-0000-00000000aaaa",
    generated_at: "2026-11-08T09:00:00Z",
    initiatives: [],
    earlier_initiatives_count: 0,
    objectives_readable: true,
    document_list_complete: true,
    metrics: [
      metric({
        checkpoint_results: [
          checkpoint({ tally: { met: 2, missed: 1, unknown: 1 } }),
          checkpoint({
            id: "cp2",
            label: null,
            due: null,
            status_reason: "Not measured yet: it is due later.",
            tally: { met: 0, missed: 0, unknown: 4 },
          }),
        ],
      }),
    ],
    initiative_named_metrics: [],
    other_metrics: [],
    skeletons_hidden: 0,
    void_metric_names: [],
    void_initiative_names: [],
    sources: {
      intent_documents: OK,
      findings: OK,
      findings_by_id: OK,
      checkpoint_results: OK,
    },
    ...over,
  };
}
