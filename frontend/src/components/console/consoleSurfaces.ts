/**
 * consoleSurfaces — the registry of every console surface's kind→attention
 * table, paired with the palette that renders it.
 *
 * ## Why this is a module and not a `const` in a test file
 *
 * `attention.test.ts` used to hold this list inline, and warned in its own doc
 * that *"forgetting to add a row is the one failure this file cannot catch"* —
 * a warning it had already earned: Wave 1 shipped three palettes and Wave 2
 * four, and **none of the seven were registered**, so each was audited only
 * beside itself. They were added by hand once the gap was noticed. Nothing
 * stopped it happening again, and Phase 3 Wave 2 (qontinui-web#1033) recorded
 * *"making that registry self-enforcing"* as a follow-up.
 *
 * Living in a module is what makes that possible: `consoleSurfaces.test.ts`
 * scans the source tree for attention tables and asserts this list names every
 * one of them. A test file cannot import another test file's local `const`,
 * so the registry had to come out first.
 *
 * ## No runtime consumer, deliberately
 *
 * Nothing in the app imports this module — it is an AUDIT registry, and its
 * import list is its whole point: it reaches into every surface's status module,
 * which is exactly what an app module must not do. It is tree-shaken out of
 * every bundle because no route reaches it. Do not import it from a component.
 *
 * ## Adding a surface
 *
 * Add one row. `module` is the path, relative to `src/`, of the file that
 * DECLARES the attention table — the scan matches on that path, so it must be
 * the declaring module and not the re-exporting one.
 *
 * See `frontend/docs/console-ui-style-guide.md` §4.2.
 */

import type { AttentionMap, AuditablePalette } from "./attention";
import { AUTHOR_GLYPH_KINDS, STATUS_BADGE_CLASS } from "./statusRow";
import { ATTENTION_BY_KIND as PIPELINE_ATTENTION } from "@/components/operations/prPipeline";
// coord's per-PR next step on the same page (plan
// `2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack`): keyed
// on WHO acts, so its table is its own.
import {
  NEXT_STEP_ATTENTION_BY_ACTOR,
  NEXT_STEP_AUTHOR_GLYPH_ACTORS,
} from "@/components/operations/nextStepStatus";
import { NEXT_STEP_ACTOR_CLASS } from "@/components/operations/NextStepView";
// The operator's one screen — plan
// `2026-09-20-what-is-the-state-of-my-projects-and-what-needs-me-is-answerable-from-one-screen`
// Phase 4. The console's landing page; its table lives beside the other
// `admin/coord` status modules.
import {
  HOME_ATTENTION_BY_KIND,
  HOME_AUTHOR_GLYPH_KINDS,
  HOME_KIND_CLASS,
} from "@/components/admin/coord/coordHomeStatus";
// Wave 1 surfaces.
import {
  PLAN_ATTENTION_BY_TONE,
  PLAN_AUTHOR_GLYPH_TONES,
  PLAN_TONE_CLASS,
} from "@/components/admin/coord/planStatus";
import {
  RECONCILIATION_ATTENTION_BY_VERDICT,
  RECONCILIATION_AUTHOR_GLYPH_VERDICTS,
  RECONCILIATION_BADGE_CLASS,
} from "@/components/admin/coord/planReconciliationStatus";
import {
  TREE_ATTENTION_BY_KIND,
  TREE_AUTHOR_GLYPH_KINDS,
  TREE_BADGE_CLASS,
} from "@/components/admin/coord/treeStatus";
import {
  QUESTION_ATTENTION_BY_KIND,
  QUESTION_AUTHOR_GLYPH_KINDS,
  QUESTION_BADGE_CLASS,
} from "@/components/admin/coord/questionStatus";
// Wave 2 surfaces.
import {
  MEMORY_ATTENTION_BY_TONE,
  MEMORY_AUTHOR_GLYPH_TONES,
  MEMORY_TONE_CLASS,
} from "@/components/admin/coord/memoryStatus";
import {
  PULL_ATTENTION_BY_VERDICT,
  PULL_AUTHOR_GLYPH_VERDICTS,
  PULL_VERDICT_CLASS,
} from "@/components/admin/coord/pullDecisionStatus";
import {
  RELEASE_ATTENTION_BY_STATE,
  RELEASE_AUTHOR_GLYPH_STATES,
  RELEASE_STATE_CLASS,
} from "@/components/admin/coord/releaseStatus";
import {
  VERIFICATION_ATTENTION_BY_KIND,
  VERIFICATION_AUTHOR_GLYPH_KINDS,
  VERIFICATION_CLASS,
} from "@/components/admin/coord/verificationStatus";
// Wave 3 surfaces.
import {
  CLAIM_ATTENTION_BY_PHASE,
  CLAIM_AUTHOR_GLYPH_PHASES,
  CLAIM_PHASE_CLASS,
} from "@/components/admin/coord/onboardingClaimStatus";
// Wave 5 surfaces.
import {
  POLICY_PROPOSAL_ATTENTION_BY_KIND,
  POLICY_PROPOSAL_AUTHOR_GLYPH_KINDS,
  POLICY_PROPOSAL_KIND_CLASS,
} from "@/app/(app)/admin/coord/prompt-document-proposals/policyProposalStatus";
import {
  CLEARANCE_ATTENTION_BY_KIND,
  CLEARANCE_AUTHOR_GLYPH_KINDS,
  CLEARANCE_RULE_CLASS,
} from "@/app/(app)/admin/coord/gate-clearance/clearanceRuleStatus";
// The findings reader — plan
// `2026-09-15-the-console-names-a-finding-it-cannot-open` Phase 2. A
// `*Status.ts` in a `_lib/` beside its own route: `attention.test.ts`'s
// `src/app/**` glob reaches it at any depth, so no discovery line was widened
// for it.
import {
  FINDING_ATTENTION_BY_RETENTION,
  FINDING_AUTHOR_GLYPH_RETENTIONS,
  FINDING_RETENTION_CLASS,
} from "@/app/(app)/admin/coord/findings/_lib/findingStatus";
// The dossier list — plan `2026-10-03-dossier-query-door-filters-sort-cursor`
// Phase 5. Same shape as findings: a `*Status.ts` in a `_lib/` beside its route.
import {
  DOSSIER_ATTENTION_BY_REMEDIATION,
  DOSSIER_AUTHOR_GLYPH_REMEDIATIONS,
  DOSSIER_REMEDIATION_CLASS,
} from "@/app/(app)/admin/coord/dossiers/_lib/dossierStatus";
// The operator-touch aggregate — plan
// `2026-08-27-operator-touch-read-and-surface` Phase C3. Same shape as
// findings: a `*Status.ts` in a `_lib/` beside its own route.
import {
  TOUCH_ATTENTION_BY_KIND,
  TOUCH_AUTHOR_GLYPH_KINDS,
  TOUCH_KIND_CLASS,
} from "@/app/(app)/admin/coord/operator-touches/_lib/operatorTouchStatus";
// Plan `2026-09-06-decision-policy-rows-are-operator-only-to-create` Phase 3a —
// the v2 decision-domain editor. Same shape as gate-clearance: a `*Status.ts`
// beside its own route.
import {
  DECISION_POLICY_ATTENTION_BY_KIND,
  DECISION_POLICY_AUTHOR_GLYPH_KINDS,
  DECISION_POLICY_CLASS,
} from "@/app/(app)/admin/coord/decision-policies/decisionPolicyStatus";
// The design reference library's capture queue (/design-refs).
import {
  JOB_ATTENTION_BY_KIND,
  JOB_PALETTE,
} from "@/app/(app)/design-refs/_lib/jobStatus";
// Wave 4 surfaces — Family C, the tables.
import {
  BEHIND_FRESHEN_ATTENTION_BY_KIND,
  PR_ATTENTION_BY_MERGE_STATUS,
} from "@/components/operations/prMergeStatus";
import {
  BEHIND_FRESHEN_AUTHOR_GLYPH_KINDS,
  BEHIND_FRESHEN_CLASS,
  PR_AUTHOR_GLYPH_STATUSES,
  PR_MERGE_STATUS_CLASS,
} from "@/app/(app)/admin/coord/prs/prStatus";
import {
  GATE_ATTENTION_BY_KIND,
  GATE_AUTHOR_GLYPH_KINDS,
  GATE_KIND_CLASS,
} from "@/app/(app)/admin/coord/gates/gateStatus";
import {
  CONTINUATION_ATTENTION_BY_KIND,
  CONTINUATION_AUTHOR_GLYPH_KINDS,
  CONTINUATION_KIND_CLASS,
} from "@/app/(app)/admin/coord/gates/continuationStatus";
import {
  POLICY_ATTENTION_BY_KIND,
  POLICY_AUTHOR_GLYPH_KINDS,
  POLICY_KIND_CLASS,
} from "@/app/(app)/admin/coord/policies/policyAutonomyStatus";
import {
  GIT_OP_ATTENTION_BY_KIND,
  GIT_OP_AUTHOR_GLYPH_KINDS,
  GIT_OP_KIND_CLASS,
} from "@/app/(app)/admin/coord/git-ops/gitOpStatus";
import {
  FEDERATION_ATTENTION_BY_KIND,
  FEDERATION_AUTHOR_GLYPH_KINDS,
  FEDERATION_KIND_CLASS,
} from "@/app/(app)/admin/coord/federation/federationStatus";
import {
  MEMBER_ATTENTION_BY_KIND,
  MEMBER_AUTHOR_GLYPH_KINDS,
  MEMBER_KIND_CLASS,
} from "@/app/(app)/admin/coord/members/memberStatus";
// Phase 4 of `2026-09-20-the-operator-plans-page-reads-the-wrong-store` — the
// three plan-library join routes that had shipped with zero consumers. Only
// forks paints a status from its table today. Candidates no longer does; its
// module stays registered because the scan finds every table in the tree. The
// follow-up queue has no table (an unowned follow-up is a backlog item, not an
// incident), so it has no row here.
import {
  FORK_ATTENTION_BY_KIND,
  FORK_AUTHOR_GLYPH_KINDS,
  FORK_KIND_CLASS,
} from "@/app/(app)/admin/coord/plan-forks/forkStatus";
import {
  CANDIDATE_ATTENTION_BY_KIND,
  CANDIDATE_AUTHOR_GLYPH_KINDS,
  CANDIDATE_KIND_CLASS,
} from "@/app/(app)/admin/coord/plan-candidates/candidateStatus";
// The consolidated sessions console — plan
// `2026-08-26-sessions-console-consolidation` Phase 1. Not under
// `admin/coord/`, and the guide's §1 scope clause is explicit that it covers
// "any operator surface added after them" for exactly this case.
import {
  SESSION_ATTENTION_BY_KIND,
  SESSION_AUTHOR_GLYPH_KINDS,
  SESSION_STATUS_CLASS,
  SESSION_WORK_ATTENTION_BY_KIND,
  SESSION_WORK_CLASS,
  SESSION_WORK_PALETTE,
} from "@/components/sessions/sessionConsoleStatus";
// The saved tab lists panel on `/sessions` — plan
// `2026-11-08-save-per-tab-runner-session-lists-on-sessions-page-kept-14-days`
// Phase 3. A `*Status.ts` beside the sessions console's own.
import {
  SAVED_SESSION_FINISHED_ATTENTION_BY_KIND,
  SAVED_SESSION_FINISHED_AUTHOR_GLYPH_KINDS,
  SAVED_SESSION_FINISHED_CLASS,
} from "@/components/sessions/savedSessionListStatus";
// The agent-text-units console files its table in a `_lib/` module rather than
// a `*Status.ts`, and was audited only beside itself (`unitRows.test.ts`)
// until the source scan in `consoleSurfaces.test.ts` found it.
import {
  ATTENTION_BY_KIND as AGENT_TEXT_UNIT_ATTENTION,
  AUTHOR_GLYPH_KINDS as AGENT_TEXT_UNIT_AUTHOR_GLYPH_KINDS,
  STATUS_BADGE_CLASS as AGENT_TEXT_UNIT_STATUS_CLASS,
} from "@/app/(app)/admin/coord/_agent-text-units/_lib/unitRows";
import {
  RUNNER_SESSION_ATTENTION_BY_KIND,
  RUNNER_SESSION_AUTHOR_GLYPH_KINDS,
  RUNNER_SESSION_BADGE_CLASS,
} from "@/components/operations/runnerStatus";
import {
  CI_REGISTRATION_ATTENTION_BY_KIND,
  CI_REGISTRATION_AUTHOR_GLYPH_KINDS,
  CI_REGISTRATION_BADGE_CLASS,
  MAINTENANCE_LEVER_ATTENTION_BY_KIND,
  MAINTENANCE_LEVER_AUTHOR_GLYPH_KINDS,
  MAINTENANCE_LEVER_BADGE_CLASS,
} from "@/components/operations/maintenanceStatus";
import {
  COORD_CREDENTIAL_ATTENTION_BY_POSTURE,
  COORD_CREDENTIAL_AUTHOR_GLYPH_KINDS,
  COORD_CREDENTIAL_BADGE_CLASS,
} from "@/components/operations/coordCredentialStatus";
import {
  LANE_FRESHNESS_ATTENTION_BY_KIND,
  LANE_FRESHNESS_PALETTE,
} from "@/components/operations/laneFreshnessStatus";
// The computers console — plan
// `2026-09-30-the-fleet-machine-is-not-a-first-class-coord-entity-and-coord-has-no-resource-model`
// Phase 5. One module declares three orthogonal tables (the computer's
// verdict, its report freshness, a watched service's state), each its own row.
import {
  COMPUTER_ATTENTION_BY_KIND,
  COMPUTER_AUTHOR_GLYPH_KINDS,
  COMPUTER_BADGE_CLASS,
  FRESHNESS_ATTENTION_BY_KIND,
  FRESHNESS_AUTHOR_GLYPH_KINDS,
  FRESHNESS_BADGE_CLASS,
  SERVICE_ATTENTION_BY_KIND,
  SERVICE_AUTHOR_GLYPH_KINDS,
  SERVICE_BADGE_CLASS,
} from "@/app/(app)/admin/coord/computers/_lib/computerStatus";
// The UI Bridge dashboard — plan `2026-10-23-console-presentation-spaces`
// Phase 6. Four tables in four modules: an action's declared effect, a page
// health result, an occlusion verdict, and an app's cross-registry presence.
import {
  EFFECT_ATTENTION_BY_KIND,
  EFFECT_AUTHOR_GLYPH_KINDS,
  EFFECT_BADGE_CLASS,
} from "@/app/(app)/admin/coord/ui-bridge/_lib/componentEffectStatus";
import {
  PAGE_HEALTH_ATTENTION_BY_KIND,
  PAGE_HEALTH_AUTHOR_GLYPH_KINDS,
  PAGE_HEALTH_BADGE_CLASS,
} from "@/app/(app)/admin/coord/ui-bridge/_lib/pageHealthStatus";
import {
  OCCLUSION_ATTENTION_BY_KIND,
  OCCLUSION_AUTHOR_GLYPH_KINDS,
  OCCLUSION_BADGE_CLASS,
} from "@/app/(app)/admin/coord/ui-bridge/_lib/occlusionStatus";
import {
  APP_PRESENCE_ATTENTION_BY_KIND,
  APP_PRESENCE_AUTHOR_GLYPH_KINDS,
  APP_PRESENCE_BADGE_CLASS,
} from "@/app/(app)/admin/coord/ui-bridge/_lib/appRegistryStatus";
// The spawn ledger — plan
// `2026-10-21-spawns-outrank-ci-and-builds-in-fleet-capacity-arbitration`
// Phase 5. Its shared kinds take the gate-continuation table's own entries.
import {
  SPAWN_ATTENTION_BY_KIND,
  SPAWN_AUTHOR_GLYPH_KINDS,
  SPAWN_KIND_CLASS,
} from "@/app/(app)/admin/coord/spawns/_lib/spawnStatus";
// Session load — plan
// `2026-10-23-session-duration-by-work-type-and-per-device-session-load`
// Phase 5. Two tables: a machine's load against its budget, and one run.
import {
  MACHINE_ATTENTION_BY_KIND,
  MACHINE_AUTHOR_GLYPH_KINDS,
  MACHINE_KIND_CLASS,
  RUN_ATTENTION_BY_KIND,
  RUN_AUTHOR_GLYPH_KINDS,
  RUN_KIND_CLASS,
} from "@/app/(app)/admin/coord/session-load/_lib/sessionLoadStatus";
// GitHub-hosted CI on the Dev Ops ▸ CI page — plan
// `2026-10-04-github-hosted-ci-is-a-per-tenant-dev-ops-setting` Phase 3.
import {
  HOSTED_CI_ATTENTION_BY_KIND,
  HOSTED_CI_AUTHOR_GLYPH_KINDS,
  HOSTED_CI_BADGE_CLASS,
} from "@/app/(app)/admin/coord/ci/_lib/hostedCiStatus";
import {
  MODEL_ACCESS_ATTENTION_BY_KIND,
  MODEL_ACCESS_AUTHOR_GLYPH_KINDS,
  MODEL_ACCESS_BADGE_CLASS,
} from "@/app/(app)/admin/coord/ci/_lib/ciModelAccessStatus";
// Image generation's per-repo overrides (tenant policy) — plan
// `2026-10-13-image-generation-and-visual-judgment` Phase 12.
import {
  IMAGE_GENERATION_ATTENTION_BY_KIND,
  IMAGE_GENERATION_AUTHOR_GLYPH_KINDS,
  IMAGE_GENERATION_BADGE_CLASS,
} from "@/app/(app)/admin/coord/tenant-policy/_lib/imageGenerationStatus";
// Per-repo follow-up dials (agent registry) — plan
// `2026-09-01-post-merge-followup-spawn-is-repo-and-content-blind` Phase 4b.
import {
  FOLLOWUP_SCOPE_ATTENTION_BY_KIND,
  FOLLOWUP_SCOPE_AUTHOR_GLYPH_KINDS,
  FOLLOWUP_SCOPE_BADGE_CLASS,
} from "@/app/(app)/admin/coord/agent-registry/_lib/repoFollowupStatus";
// The CI dashboard — plan `2026-10-04-ci-dashboard-in-the-dev-ops-console`
// Phase 3. One module, two orthogonal tables: a pool's verdict and a repo's.
import {
  CI_POOL_ATTENTION_BY_KIND,
  CI_POOL_AUTHOR_GLYPH_KINDS,
  CI_POOL_BADGE_CLASS,
  CI_REPO_ATTENTION_BY_KIND,
  CI_REPO_AUTHOR_GLYPH_KINDS,
  CI_REPO_BADGE_CLASS,
} from "@/app/(app)/admin/coord/ci/_lib/ciDashboardStatus";
// The Train tab's per-repo CI strip — its main-verdict badge. Plan
// `2026-09-13-a-push-only-deploy-workflow-reds-main-and-no-pr-can-clear-it`.
import {
  CI_VERDICT_ATTENTION_BY_VERDICT,
  CI_VERDICT_AUTHOR_GLYPH_KINDS,
  CI_VERDICT_BADGE_CLASS,
} from "@/components/operations/ciVerdictStatus";
import {
  CAPABILITY_ATTENTION_BY_STATE,
  CAPABILITY_AUTHOR_GLYPH_KINDS,
  CAPABILITY_BADGE_CLASS,
  DATABASE_ATTENTION_BY_STATE,
  DATABASE_AUTHOR_GLYPH_KINDS,
  DATABASE_BADGE_CLASS,
  WEDGE_ATTENTION_BY_STATE,
  WEDGE_AUTHOR_GLYPH_KINDS,
  WEDGE_BADGE_CLASS,
} from "@/components/operations/runnerReportStatus";
import {
  DOMAIN_COST_VERDICT_ATTENTION_BY_KIND,
  DOMAIN_COST_VERDICT_AUTHOR_GLYPH_KINDS,
  DOMAIN_COST_VERDICT_BADGE_CLASS,
} from "@/components/operations/domainCostStatus";
// The PR hold control — plan `2026-10-04-coord-pr-hold-without-github-drafts`
// Phase 4.
import {
  PR_HOLD_ATTENTION_BY_KIND,
  PR_HOLD_AUTHOR_GLYPH_KINDS,
  PR_HOLD_BADGE_CLASS,
} from "@/components/operations/prHoldStatus";
// Subprojects — plan
// `2026-11-08-subprojects-group-sessions-gates-and-plans-and-say-why-one-stalled`
// Phase 6. One module, three orthogonal tables: a subproject's headline, a
// member session's liveness and a member gate's mover.
import {
  SUBPROJECT_ATTENTION_BY_HEADLINE,
  SUBPROJECT_AUTHOR_GLYPH_HEADLINES,
  SUBPROJECT_GATE_ATTENTION_BY_KIND,
  SUBPROJECT_GATE_AUTHOR_GLYPH_KINDS,
  SUBPROJECT_GATE_CLASS,
  SUBPROJECT_HEADLINE_CLASS,
  SUBPROJECT_SESSION_ATTENTION_BY_KIND,
  SUBPROJECT_SESSION_AUTHOR_GLYPH_KINDS,
  SUBPROJECT_SESSION_CLASS,
} from "@/components/admin/coord/subprojects/subprojectStatus";
// How far a plan got — plan
// `2027-01-02-the-subproject-page-shows-how-far-its-plan-got` Phase 2: the
// state of a plan, its phases and what it waits for.
import {
  PLAN_PHASE_ATTENTION_BY_STATE,
  PLAN_PHASE_AUTHOR_GLYPH_STATES,
  PLAN_PHASE_CLASS,
  PLAN_STATE_ATTENTION_BY_TONE,
  PLAN_STATE_AUTHOR_GLYPH_TONES,
  PLAN_STATE_CLASS,
  PLAN_WAIT_ATTENTION_BY_MARK,
  PLAN_WAIT_AUTHOR_GLYPH_MARKS,
  PLAN_WAIT_CLASS,
} from "@/components/admin/coord/plan-progress/planProgressStatus";
// Topics — plan
// `2026-11-16-subproject-topics-agents-and-coord-group-subprojects-into-topics-without-the-operator`
// Phase 8. A topic's headline rolled up from its confirmed member subprojects.
import {
  TOPIC_ATTENTION_BY_HEADLINE,
  TOPIC_AUTHOR_GLYPH_HEADLINES,
  TOPIC_HEADLINE_CLASS,
} from "@/components/admin/coord/topics/topicStatus";

export interface ConsoleSurface {
  /** Human-readable name + route, for the test's `it(...)` title. */
  surface: string;
  /**
   * Path of the module DECLARING `attentionByKind`, relative to `src/` and
   * spelled with forward slashes. The self-enforcement scan matches on this,
   * so it must name the declaring file — not a barrel that re-exports it.
   */
  module: string;
  attentionByKind: AttentionMap<string>;
  palette: AuditablePalette<string>;
  /** Kinds whose badge class is resolved per row — see `paletteDisagreements`. */
  perRowKinds?: ReadonlySet<string>;
}

/**
 * Every kind→attention table in the console, paired with the palette that
 * renders it. One row per surface.
 */
export const CONSOLE_PALETTES: ReadonlyArray<ConsoleSurface> = [
  {
    surface: "operator home (/admin/coord/home)",
    module: "components/admin/coord/coordHomeStatus.ts",
    attentionByKind: HOME_ATTENTION_BY_KIND,
    palette: {
      badgeClass: HOME_KIND_CLASS,
      authorGlyphKinds: HOME_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "PR hold control (/admin/coord/prs, /admin/coord/pipeline)",
    module: "components/operations/prHoldStatus.ts",
    attentionByKind: PR_HOLD_ATTENTION_BY_KIND,
    palette: {
      badgeClass: PR_HOLD_BADGE_CLASS,
      authorGlyphKinds: PR_HOLD_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "findings (/admin/coord/findings)",
    module: "app/(app)/admin/coord/findings/_lib/findingStatus.ts",
    attentionByKind: FINDING_ATTENTION_BY_RETENTION,
    palette: {
      badgeClass: FINDING_RETENTION_CLASS,
      authorGlyphKinds: FINDING_AUTHOR_GLYPH_RETENTIONS as ReadonlySet<string>,
    },
  },
  {
    surface: "dossiers (/admin/coord/dossiers)",
    module: "app/(app)/admin/coord/dossiers/_lib/dossierStatus.ts",
    attentionByKind: DOSSIER_ATTENTION_BY_REMEDIATION,
    palette: {
      badgeClass: DOSSIER_REMEDIATION_CLASS,
      authorGlyphKinds:
        DOSSIER_AUTHOR_GLYPH_REMEDIATIONS as ReadonlySet<string>,
    },
  },
  {
    surface: "operator touches (/admin/coord/operator-touches)",
    module:
      "app/(app)/admin/coord/operator-touches/_lib/operatorTouchStatus.ts",
    attentionByKind: TOUCH_ATTENTION_BY_KIND,
    palette: {
      badgeClass: TOUCH_KIND_CLASS,
      authorGlyphKinds: TOUCH_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "merge pipeline (/admin/coord/pipeline)",
    module: "components/operations/prPipeline.ts",
    attentionByKind: PIPELINE_ATTENTION,
    palette: {
      badgeClass: STATUS_BADGE_CLASS,
      authorGlyphKinds: AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    // author / agent_session / operator must do work → red; coord will clear
    // it → amber; train, CI and nobody are calm; an actor this build does not
    // know is the ignorance floor.
    surface: "PR next step (/admin/coord/pipeline)",
    module: "components/operations/nextStepStatus.ts",
    attentionByKind: NEXT_STEP_ATTENTION_BY_ACTOR,
    palette: {
      badgeClass: NEXT_STEP_ACTOR_CLASS,
      authorGlyphKinds: NEXT_STEP_AUTHOR_GLYPH_ACTORS as ReadonlySet<string>,
    },
  },
  // --- Phase 3 Wave 1 -------------------------------------------------------
  {
    surface:
      "work units (/admin/coord/work-units, /admin/coord/spawn, /history)",
    module: "components/admin/coord/planStatus.ts",
    attentionByKind: PLAN_ATTENTION_BY_TONE,
    palette: {
      badgeClass: PLAN_TONE_CLASS,
      authorGlyphKinds: PLAN_AUTHOR_GLYPH_TONES as ReadonlySet<string>,
    },
  },
  {
    // The plan CORPUS, reconciled three ways — a different surface from the
    // work-unit list above and a different vocabulary: its kinds are the
    // route's three VERDICTS, not a status tone. `unknown` is amber by the
    // guide's stated exception (an amber painted on ignorance), and it is the
    // largest bucket here because axis C is page-scoped.
    surface: "plan reconciliation (/admin/coord/plans)",
    module: "components/admin/coord/planReconciliationStatus.ts",
    attentionByKind: RECONCILIATION_ATTENTION_BY_VERDICT,
    palette: {
      badgeClass: RECONCILIATION_BADGE_CLASS,
      authorGlyphKinds:
        RECONCILIATION_AUTHOR_GLYPH_VERDICTS as ReadonlySet<string>,
    },
  },
  {
    surface: "trees (/admin/coord/trees)",
    module: "components/admin/coord/treeStatus.ts",
    attentionByKind: TREE_ATTENTION_BY_KIND,
    palette: {
      badgeClass: TREE_BADGE_CLASS,
      authorGlyphKinds: TREE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "questions (/admin/coord/questions)",
    module: "components/admin/coord/questionStatus.ts",
    attentionByKind: QUESTION_ATTENTION_BY_KIND,
    palette: {
      badgeClass: QUESTION_BADGE_CLASS,
      authorGlyphKinds: QUESTION_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- Phase 3 Wave 2 -------------------------------------------------------
  {
    surface: "memory (/admin/coord/memory)",
    module: "components/admin/coord/memoryStatus.ts",
    attentionByKind: MEMORY_ATTENTION_BY_TONE,
    palette: {
      badgeClass: MEMORY_TONE_CLASS,
      authorGlyphKinds: MEMORY_AUTHOR_GLYPH_TONES as ReadonlySet<string>,
    },
  },
  {
    surface: "pull decisions (/admin/coord/pull-decisions)",
    module: "components/admin/coord/pullDecisionStatus.ts",
    attentionByKind: PULL_ATTENTION_BY_VERDICT,
    palette: {
      badgeClass: PULL_VERDICT_CLASS,
      authorGlyphKinds: PULL_AUTHOR_GLYPH_VERDICTS as ReadonlySet<string>,
    },
  },
  {
    surface: "releases (/admin/coord/releases)",
    module: "components/admin/coord/releaseStatus.ts",
    attentionByKind: RELEASE_ATTENTION_BY_STATE,
    palette: {
      badgeClass: RELEASE_STATE_CLASS,
      authorGlyphKinds: RELEASE_AUTHOR_GLYPH_STATES as ReadonlySet<string>,
    },
  },
  {
    surface: "land + deploy verification (/admin/coord/lands, /deploys)",
    module: "components/admin/coord/verificationStatus.ts",
    attentionByKind: VERIFICATION_ATTENTION_BY_KIND,
    palette: {
      badgeClass: VERIFICATION_CLASS,
      authorGlyphKinds: VERIFICATION_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- Phase 3 Wave 3 -------------------------------------------------------
  {
    surface: "onboarding claim (/admin/coord/onboarding-status)",
    module: "components/admin/coord/onboardingClaimStatus.ts",
    attentionByKind: CLAIM_ATTENTION_BY_PHASE,
    palette: {
      badgeClass: CLAIM_PHASE_CLASS,
      authorGlyphKinds: CLAIM_AUTHOR_GLYPH_PHASES as ReadonlySet<string>,
    },
  },
  // --- Phase 3 Wave 5 -------------------------------------------------------
  {
    surface: "policy-edit proposals (/admin/coord/prompt-document-proposals)",
    module:
      "app/(app)/admin/coord/prompt-document-proposals/policyProposalStatus.ts",
    attentionByKind: POLICY_PROPOSAL_ATTENTION_BY_KIND,
    palette: {
      badgeClass: POLICY_PROPOSAL_KIND_CLASS,
      authorGlyphKinds:
        POLICY_PROPOSAL_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "gate-clearance rules (/admin/coord/gate-clearance)",
    module: "app/(app)/admin/coord/gate-clearance/clearanceRuleStatus.ts",
    attentionByKind: CLEARANCE_ATTENTION_BY_KIND,
    palette: {
      badgeClass: CLEARANCE_RULE_CLASS,
      authorGlyphKinds: CLEARANCE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "decision policies (/admin/coord/decision-policies)",
    module: "app/(app)/admin/coord/decision-policies/decisionPolicyStatus.ts",
    attentionByKind: DECISION_POLICY_ATTENTION_BY_KIND,
    palette: {
      badgeClass: DECISION_POLICY_CLASS,
      authorGlyphKinds:
        DECISION_POLICY_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- Phase 3 Wave 4 — Family C, the tables --------------------------------
  {
    surface: "open PRs (/admin/coord/prs)",
    module: "components/operations/prMergeStatus.ts",
    attentionByKind: PR_ATTENTION_BY_MERGE_STATUS,
    palette: {
      badgeClass: PR_MERGE_STATUS_CLASS,
      authorGlyphKinds: PR_AUTHOR_GLYPH_STATUSES as ReadonlySet<string>,
    },
  },
  {
    // The served freshen readings, which that page's palette adds to the
    // tokens; `prPipeline` carries the same two kinds in its own table.
    surface: "open PRs, served freshen readings (/admin/coord/prs)",
    module: "components/operations/prMergeStatus.ts",
    attentionByKind: BEHIND_FRESHEN_ATTENTION_BY_KIND,
    palette: {
      badgeClass: BEHIND_FRESHEN_CLASS,
      authorGlyphKinds:
        BEHIND_FRESHEN_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "gates (/admin/coord/gates)",
    module: "app/(app)/admin/coord/gates/gateStatus.ts",
    attentionByKind: GATE_ATTENTION_BY_KIND,
    palette: {
      badgeClass: GATE_KIND_CLASS,
      authorGlyphKinds: GATE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    // The SECOND palette on the gates page: a gate's verdict and its
    // continuation's fate are independent facts (a cleared gate can carry a
    // continuation that failed to spawn), so they are two audited tables on
    // one surface rather than one widened union.
    surface: "gate continuations (/admin/coord/gates)",
    module: "app/(app)/admin/coord/gates/continuationStatus.ts",
    attentionByKind: CONTINUATION_ATTENTION_BY_KIND,
    palette: {
      badgeClass: CONTINUATION_KIND_CLASS,
      authorGlyphKinds: CONTINUATION_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "tenant autonomy (/admin/coord/policies)",
    module: "app/(app)/admin/coord/policies/policyAutonomyStatus.ts",
    attentionByKind: POLICY_ATTENTION_BY_KIND,
    palette: {
      badgeClass: POLICY_KIND_CLASS,
      authorGlyphKinds: POLICY_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "git-op feed (/admin/coord/git-ops)",
    module: "app/(app)/admin/coord/git-ops/gitOpStatus.ts",
    attentionByKind: GIT_OP_ATTENTION_BY_KIND,
    palette: {
      badgeClass: GIT_OP_KIND_CLASS,
      authorGlyphKinds: GIT_OP_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "memory federation (/admin/coord/federation)",
    module: "app/(app)/admin/coord/federation/federationStatus.ts",
    attentionByKind: FEDERATION_ATTENTION_BY_KIND,
    palette: {
      badgeClass: FEDERATION_KIND_CLASS,
      authorGlyphKinds: FEDERATION_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "member access (/admin/coord/members)",
    module: "app/(app)/admin/coord/members/memberStatus.ts",
    attentionByKind: MEMBER_ATTENTION_BY_KIND,
    palette: {
      badgeClass: MEMBER_KIND_CLASS,
      authorGlyphKinds: MEMBER_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    // Documents stored more than once. NO kind is `author`: there is no row a
    // person must act on. `waiting` marks the rows worth a look, such as a copy
    // that is newer than the one the scan reads, or one that nothing updates.
    surface: "plan forks (/admin/coord/plan-forks)",
    module: "app/(app)/admin/coord/plan-forks/forkStatus.ts",
    attentionByKind: FORK_ATTENTION_BY_KIND,
    palette: {
      badgeClass: FORK_KIND_CLASS,
      authorGlyphKinds: FORK_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    // Kept for the audit alone: the page no longer renders this table. NO kind
    // here is `author`: an unpicked candidate is the normal state of a backlog.
    // The empty glyph set is audited against that by `paletteDisagreements`'s
    // size clause.
    surface: "plan candidates (module only; the page renders no palette)",
    module: "app/(app)/admin/coord/plan-candidates/candidateStatus.ts",
    attentionByKind: CANDIDATE_ATTENTION_BY_KIND,
    palette: {
      badgeClass: CANDIDATE_KIND_CLASS,
      authorGlyphKinds: CANDIDATE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "agent text units (/admin/coord/agent-text-units)",
    module: "app/(app)/admin/coord/_agent-text-units/_lib/unitRows.ts",
    attentionByKind: AGENT_TEXT_UNIT_ATTENTION,
    palette: {
      badgeClass: AGENT_TEXT_UNIT_STATUS_CLASS,
      authorGlyphKinds:
        AGENT_TEXT_UNIT_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    // The SECOND credential axis on the Dev Ops machine row: `coordState`
    // says whether coord still reaches the machine, this says whether the
    // machine still reaches coord. Its `unknown` is amber BY FLOOR and is
    // rendered, not skipped — a device nothing measured is the whole defect
    // plan `2026-09-12-runner-loads-with-an-expired-coord-credential-and-…`
    // exists to surface.
    surface: "coord credential (/admin/coord/devops)",
    module: "components/operations/coordCredentialStatus.ts",
    attentionByKind: COORD_CREDENTIAL_ATTENTION_BY_POSTURE,
    palette: {
      badgeClass: COORD_CREDENTIAL_BADGE_CLASS,
      authorGlyphKinds:
        COORD_CREDENTIAL_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    // Which of a machine's sample lanes went quiet (plan
    // `2026-11-04-devops-a-silent-wsl-lane-reads-healthy-because-freshness-
    // is-graded-on-the-newest-lane`, Done-when 5). `unknown` is amber BY FLOOR
    // and rendered: a failed or absent per-lane read must never pass for
    // "no stale lanes", which is the newest-lane defect itself.
    surface: "lane freshness (/admin/coord/devops)",
    module: "components/operations/laneFreshnessStatus.ts",
    attentionByKind: LANE_FRESHNESS_ATTENTION_BY_KIND,
    palette: {
      badgeClass: LANE_FRESHNESS_PALETTE.badgeClass,
      authorGlyphKinds:
        LANE_FRESHNESS_PALETTE.authorGlyphKinds as ReadonlySet<string>,
    },
  },
  {
    // One row per session on a runner being wound down. `unknown` is amber BY
    // FLOOR and rendered, not skipped: a session whose readiness report is
    // stale may still be blocking the rebuild the operator is waiting on
    // (plan `2026-09-13-drained-runner-never-reaches-idle` Phase 8).
    surface: "runner wind-down (/admin/coord/machine-maintenance)",
    module: "components/operations/runnerStatus.ts",
    attentionByKind: RUNNER_SESSION_ATTENTION_BY_KIND,
    palette: {
      badgeClass: RUNNER_SESSION_BADGE_CLASS,
      authorGlyphKinds:
        RUNNER_SESSION_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- the operations ratchet's readout ------------------------------------
  // Plan `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
  // Phase 8. Two tables on the Dev Ops machine rows — the runner's own
  // capability verdicts (`unknown` amber by floor: a record coord aged, or a
  // state this build has no label for) and its wedge incidents — and the
  // domain cost verdict on the Overview.
  {
    surface: "runner capability (/admin/coord/devops)",
    module: "components/operations/runnerReportStatus.ts",
    attentionByKind: CAPABILITY_ATTENTION_BY_STATE,
    palette: {
      badgeClass: CAPABILITY_BADGE_CLASS,
      authorGlyphKinds: CAPABILITY_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "runner wedge incidents (/admin/coord/devops)",
    module: "components/operations/runnerReportStatus.ts",
    attentionByKind: WEDGE_ATTENTION_BY_STATE,
    palette: {
      badgeClass: WEDGE_BADGE_CLASS,
      authorGlyphKinds: WEDGE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    // Coord's runner-database verdict on the same machine rows — plan
    // `2026-11-27-devops-runner-database-degraded-is-invisible-to-coord`
    // Phase 6. Red only on coord's `boot_without_database` reason with a
    // known onset and a sustain source, as coord fires (the degraded arm,
    // breaker opened at boot): on its placeholder-DSN boot
    // paths the runner cannot recover in-process, and coord keys its critical
    // alert on that reason, as this kind does (two degraded-arm boot paths
    // hold a real URL and recover once the database answers). A breaker that
    // opened at runtime, on either arm, is amber (its own trial closes it);
    // `unknown` amber by floor.
    surface: "runner database (/admin/coord/devops)",
    module: "components/operations/runnerReportStatus.ts",
    attentionByKind: DATABASE_ATTENTION_BY_STATE,
    palette: {
      badgeClass: DATABASE_BADGE_CLASS,
      authorGlyphKinds: DATABASE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "domain cost verdict (/overview)",
    module: "components/operations/domainCostStatus.ts",
    attentionByKind: DOMAIN_COST_VERDICT_ATTENTION_BY_KIND,
    palette: {
      badgeClass: DOMAIN_COST_VERDICT_BADGE_CLASS,
      authorGlyphKinds:
        DOMAIN_COST_VERDICT_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    // One row per maintenance lever (agent work, CI) on the machine being
    // prepared for a restart (plan
    // `2026-09-28-machine-maintenance-pause-ci-and-drain-in-one-place` §D7).
    // A partial CI pause, a hand-restored label and "no CI host linked" are
    // `author` — each stays as it is until an operator acts.
    surface: "maintenance lever (/admin/coord/machine-maintenance)",
    module: "components/operations/maintenanceStatus.ts",
    attentionByKind: MAINTENANCE_LEVER_ATTENTION_BY_KIND,
    palette: {
      badgeClass: MAINTENANCE_LEVER_BADGE_CLASS,
      authorGlyphKinds:
        MAINTENANCE_LEVER_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    // One row per GitHub registration of the machine's CI host. `busy` and an
    // idle reading taken BEFORE the pause are `waiting` — both clear on their
    // own (the job finishes; the next registrar poll lands).
    surface: "CI registration (/admin/coord/machine-maintenance)",
    module: "components/operations/maintenanceStatus.ts",
    attentionByKind: CI_REGISTRATION_ATTENTION_BY_KIND,
    palette: {
      badgeClass: CI_REGISTRATION_BADGE_CLASS,
      authorGlyphKinds:
        CI_REGISTRATION_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- the consolidated sessions console ------------------------------------
  {
    surface: "sessions (/sessions)",
    module: "components/sessions/sessionConsoleStatus.ts",
    attentionByKind: SESSION_ATTENTION_BY_KIND,
    palette: {
      badgeClass: SESSION_STATUS_CLASS,
      authorGlyphKinds: SESSION_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // The one-word table behind a saved tab list's `finished` badge. The session
  // list itself does not paint it: there `finished` is one of the states of the
  // row above. It names the SAME module as that row, which is why the
  // uniqueness clause in `consoleSurfaces.test.ts` is keyed on the table, not
  // the module.
  {
    surface: "sessions — work axis (/sessions)",
    module: "components/sessions/sessionConsoleStatus.ts",
    attentionByKind: SESSION_WORK_ATTENTION_BY_KIND,
    palette: {
      badgeClass: SESSION_WORK_CLASS,
      authorGlyphKinds:
        SESSION_WORK_PALETTE.authorGlyphKinds as ReadonlySet<string>,
    },
  },
  // A saved tab list's whole finished badge: the table above (its `finished`
  // wears the same class) plus the `unknown` a snapshot can hold — amber BY
  // FLOOR, since coord was read once, at capture, and that read can fail.
  {
    surface: "saved tab lists — finished (/sessions)",
    module: "components/sessions/savedSessionListStatus.ts",
    attentionByKind: SAVED_SESSION_FINISHED_ATTENTION_BY_KIND,
    palette: {
      badgeClass: SAVED_SESSION_FINISHED_CLASS,
      authorGlyphKinds:
        SAVED_SESSION_FINISHED_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- the computers console ----------------------------------------------
  {
    surface: "computers — verdict (/admin/coord/computers)",
    module: "app/(app)/admin/coord/computers/_lib/computerStatus.ts",
    attentionByKind: COMPUTER_ATTENTION_BY_KIND,
    palette: {
      badgeClass: COMPUTER_BADGE_CLASS,
      authorGlyphKinds: COMPUTER_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "computers — report freshness (/admin/coord/computers)",
    module: "app/(app)/admin/coord/computers/_lib/computerStatus.ts",
    attentionByKind: FRESHNESS_ATTENTION_BY_KIND,
    palette: {
      badgeClass: FRESHNESS_BADGE_CLASS,
      authorGlyphKinds: FRESHNESS_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface:
      "computers — watched services (/admin/coord/computers/[computerId])",
    module: "app/(app)/admin/coord/computers/_lib/computerStatus.ts",
    attentionByKind: SERVICE_ATTENTION_BY_KIND,
    palette: {
      badgeClass: SERVICE_BADGE_CLASS,
      authorGlyphKinds: SERVICE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- the UI Bridge dashboard ---------------------------------------------
  {
    // The three declared classes are calm — a declaration is a fact, not a
    // fault — and only an UNDECLARED action is amber, the ignorance floor.
    surface: "component action effects (/admin/coord/ui-bridge)",
    module: "app/(app)/admin/coord/ui-bridge/_lib/componentEffectStatus.ts",
    attentionByKind: EFFECT_ATTENTION_BY_KIND,
    palette: {
      badgeClass: EFFECT_BADGE_CLASS,
      authorGlyphKinds: EFFECT_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "page health (/admin/coord/ui-bridge)",
    module: "app/(app)/admin/coord/ui-bridge/_lib/pageHealthStatus.ts",
    attentionByKind: PAGE_HEALTH_ATTENTION_BY_KIND,
    palette: {
      badgeClass: PAGE_HEALTH_BADGE_CLASS,
      authorGlyphKinds: PAGE_HEALTH_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    // `clear` only with occlusion data observed; a clear sweep that observed
    // none is `unknown`, amber, never calm. The row reads the relayed
    // visibility sweep, asked with page health (qontinui-runner `d4c64ad06`).
    surface: "occlusion (/admin/coord/ui-bridge)",
    module: "app/(app)/admin/coord/ui-bridge/_lib/occlusionStatus.ts",
    attentionByKind: OCCLUSION_ATTENTION_BY_KIND,
    palette: {
      badgeClass: OCCLUSION_BADGE_CLASS,
      authorGlyphKinds: OCCLUSION_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "app registry presence (/admin/coord/ui-bridge)",
    module: "app/(app)/admin/coord/ui-bridge/_lib/appRegistryStatus.ts",
    attentionByKind: APP_PRESENCE_ATTENTION_BY_KIND,
    palette: {
      badgeClass: APP_PRESENCE_BADGE_CLASS,
      authorGlyphKinds: APP_PRESENCE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- the spawn ledger --------------------------------------------------
  {
    // The gates page's continuation vocabulary plus the two ledger-only
    // states (`queued`, `superseded`), so both surfaces paint a shared word
    // the same way.
    surface: "spawn requests (/admin/coord/spawns/requests)",
    module: "app/(app)/admin/coord/spawns/_lib/spawnStatus.ts",
    attentionByKind: SPAWN_ATTENTION_BY_KIND,
    palette: {
      badgeClass: SPAWN_KIND_CLASS,
      authorGlyphKinds: SPAWN_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- session load -----------------------------------------------------
  {
    // Nothing is red on this surface: it measures load, and admission acts.
    surface: "session-load machines (/admin/coord/session-load)",
    module: "app/(app)/admin/coord/session-load/_lib/sessionLoadStatus.ts",
    attentionByKind: MACHINE_ATTENTION_BY_KIND,
    palette: {
      badgeClass: MACHINE_KIND_CLASS,
      authorGlyphKinds: MACHINE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "session runs (/admin/coord/session-load)",
    module: "app/(app)/admin/coord/session-load/_lib/sessionLoadStatus.ts",
    attentionByKind: RUN_ATTENTION_BY_KIND,
    palette: {
      badgeClass: RUN_KIND_CLASS,
      authorGlyphKinds: RUN_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- GitHub-hosted CI (Dev Ops) ----------------------------------------
  {
    surface: "GitHub-hosted CI (/admin/coord/ci)",
    module: "app/(app)/admin/coord/ci/_lib/hostedCiStatus.ts",
    attentionByKind: HOSTED_CI_ATTENTION_BY_KIND,
    palette: {
      badgeClass: HOSTED_CI_BADGE_CLASS,
      authorGlyphKinds: HOSTED_CI_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- model access for CI steps (Dev Ops) -------------------------------
  {
    // On and off are both a setting in effect, so calm; only an unreadable
    // (or row-less `off`) value is amber — never painted as the `on` default.
    surface: "model access for CI steps (/admin/coord/ci)",
    module: "app/(app)/admin/coord/ci/_lib/ciModelAccessStatus.ts",
    attentionByKind: MODEL_ACCESS_ATTENTION_BY_KIND,
    palette: {
      badgeClass: MODEL_ACCESS_BADGE_CLASS,
      authorGlyphKinds: MODEL_ACCESS_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- image generation's per-repo overrides (tenant policy) -------------
  {
    // A level in effect (`off` included) is a setting somebody chose, so
    // calm; only a level this console cannot read is amber.
    surface: "image generation repo overrides (/admin/coord/tenant-policy)",
    module: "app/(app)/admin/coord/tenant-policy/_lib/imageGenerationStatus.ts",
    attentionByKind: IMAGE_GENERATION_ATTENTION_BY_KIND,
    palette: {
      badgeClass: IMAGE_GENERATION_BADGE_CLASS,
      authorGlyphKinds:
        IMAGE_GENERATION_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- per-repo follow-up dials (agent registry) -------------------------
  {
    // A configured scope (even `none`) is a setting in effect, so calm; only
    // an unreadable preference is amber — never painted as the `all` default.
    surface: "post-merge follow-up scope (/admin/coord/agent-registry)",
    module: "app/(app)/admin/coord/agent-registry/_lib/repoFollowupStatus.ts",
    attentionByKind: FOLLOWUP_SCOPE_ATTENTION_BY_KIND,
    palette: {
      badgeClass: FOLLOWUP_SCOPE_BADGE_CLASS,
      authorGlyphKinds:
        FOLLOWUP_SCOPE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- the CI dashboard ------------------------------------------------------
  {
    // Every non-measured state is amber BY FLOOR and rendered with its
    // reason, never calm: a pool coord could not measure is the
    // "0 runners vs UNKNOWN" defect the plan exists to end.
    surface: "CI pools (/admin/coord/ci)",
    module: "app/(app)/admin/coord/ci/_lib/ciDashboardStatus.ts",
    attentionByKind: CI_POOL_ATTENTION_BY_KIND,
    palette: {
      badgeClass: CI_POOL_BADGE_CLASS,
      authorGlyphKinds: CI_POOL_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "CI repos (/admin/coord/ci)",
    module: "app/(app)/admin/coord/ci/_lib/ciDashboardStatus.ts",
    attentionByKind: CI_REPO_ATTENTION_BY_KIND,
    palette: {
      badgeClass: CI_REPO_BADGE_CLASS,
      authorGlyphKinds: CI_REPO_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "CI repo strip (/admin/coord/pipeline, Train tab)",
    module: "components/operations/ciVerdictStatus.ts",
    attentionByKind: CI_VERDICT_ATTENTION_BY_VERDICT,
    palette: {
      badgeClass: CI_VERDICT_BADGE_CLASS,
      authorGlyphKinds: CI_VERDICT_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- subprojects ------------------------------------------------------------
  {
    // needs_you and stalled are red: a stalled subproject has nothing alive
    // moving it and the plan does not auto-continue it (F2), so nothing but a
    // person resolves it. waiting names its mover; unknown is the ignorance
    // floor. working and done are calm.
    surface:
      "subprojects (/admin/coord/subprojects, /admin/coord/subprojects/[id])",
    module: "components/admin/coord/subprojects/subprojectStatus.ts",
    attentionByKind: SUBPROJECT_ATTENTION_BY_HEADLINE,
    palette: {
      badgeClass: SUBPROJECT_HEADLINE_CLASS,
      authorGlyphKinds:
        SUBPROJECT_AUTHOR_GLYPH_HEADLINES as ReadonlySet<string>,
    },
  },
  {
    surface: "subproject member sessions (/admin/coord/subprojects/[id])",
    module: "components/admin/coord/subprojects/subprojectStatus.ts",
    attentionByKind: SUBPROJECT_SESSION_ATTENTION_BY_KIND,
    palette: {
      badgeClass: SUBPROJECT_SESSION_CLASS,
      authorGlyphKinds:
        SUBPROJECT_SESSION_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  {
    surface: "subproject member gates (/admin/coord/subprojects/[id])",
    module: "components/admin/coord/subprojects/subprojectStatus.ts",
    attentionByKind: SUBPROJECT_GATE_ATTENTION_BY_KIND,
    palette: {
      badgeClass: SUBPROJECT_GATE_CLASS,
      authorGlyphKinds:
        SUBPROJECT_GATE_AUTHOR_GLYPH_KINDS as ReadonlySet<string>,
    },
  },
  // --- how far a plan got -----------------------------------------------------
  {
    // Keyed by the colour: a state's colour is worked out with its sentence,
    // and one state can have two. Red is a plan that nothing is set to start
    // or that waits for the operator.
    surface: "the state of a plan (/admin/coord/subprojects/<plan>)",
    module: "components/admin/coord/plan-progress/planProgressStatus.ts",
    attentionByKind: PLAN_STATE_ATTENTION_BY_TONE,
    palette: {
      badgeClass: PLAN_STATE_CLASS,
      authorGlyphKinds: PLAN_STATE_AUTHOR_GLYPH_TONES as ReadonlySet<string>,
    },
  },
  {
    surface: "the phases of a plan (/admin/coord/subprojects/<plan>)",
    module: "components/admin/coord/plan-progress/planProgressStatus.ts",
    attentionByKind: PLAN_PHASE_ATTENTION_BY_STATE,
    palette: {
      badgeClass: PLAN_PHASE_CLASS,
      authorGlyphKinds: PLAN_PHASE_AUTHOR_GLYPH_STATES as ReadonlySet<string>,
    },
  },
  {
    // A wait that can never end is red only where nothing else can start the
    // plan; elsewhere nobody is held up by it.
    surface: "what a plan waits for (/admin/coord/subprojects/<plan>)",
    module: "components/admin/coord/plan-progress/planProgressStatus.ts",
    attentionByKind: PLAN_WAIT_ATTENTION_BY_MARK,
    palette: {
      badgeClass: PLAN_WAIT_CLASS,
      authorGlyphKinds: PLAN_WAIT_AUTHOR_GLYPH_MARKS as ReadonlySet<string>,
    },
  },
  // --- topics -----------------------------------------------------------------
  {
    // The subprojects' headline vocabulary, rolled up: needs_you and stalled
    // are red because a confirmed member needs a person; waiting names its
    // movers; unknown is the ignorance floor (never rolled up, or resting on
    // unread members). working and done are calm.
    surface: "topics (/admin/coord/topics, /admin/coord/topics/[id])",
    module: "components/admin/coord/topics/topicStatus.ts",
    attentionByKind: TOPIC_ATTENTION_BY_HEADLINE,
    palette: {
      badgeClass: TOPIC_HEADLINE_CLASS,
      authorGlyphKinds: TOPIC_AUTHOR_GLYPH_HEADLINES as ReadonlySet<string>,
    },
  },
  // --- design reference library -----------------------------------------------
  {
    // A proposal waits for the operator's approval and a failure for their
    // retry: both red. A running capture waits on the worker.
    surface: "capture jobs (/design-refs)",
    module: "app/(app)/design-refs/_lib/jobStatus.ts",
    attentionByKind: JOB_ATTENTION_BY_KIND,
    palette: {
      badgeClass: JOB_PALETTE.badgeClass,
      authorGlyphKinds: JOB_PALETTE.authorGlyphKinds as ReadonlySet<string>,
    },
  },
];
