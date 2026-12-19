"use client";

/**
 * /admin/coord/overlord — the overlord's intervention ledger, and the
 * operator's labels on it.
 *
 * Plan `2026-10-01-overlord-session-supervisor-classifies-stops-and-absorbs-avoidable-escalations`
 * Phase 5 (Revision 4). This page is the `operator_page` label source of
 * Phase 2b: every label it writes goes through the admin label route, which
 * coord stamps `label_source: operator_page` with the operator's user id.
 *
 * ## Structure, top to bottom
 *
 * 1. **R1** — a `<HealthStrip>` DERIVED from the three reads below
 *    (`deriveLedgerHealth`): the whole ledger, the ledger section's page and
 *    the served stop-short-rate document. No fourth fetch.
 *
 * The finishes, the escalations, the cleared re-checks and every headline
 * come from ONE unfiltered read of the whole ledger (`FULL_LEDGER_QUERY`):
 * coord filters a chain by its newest row, and a re-check or re-judgment
 * that supersedes a finish or an escalation would take it out of a filtered
 * read and out of every count built on one.
 * 2. **Headlines** — the agreement share, its false-finish sibling and the
 *    served stop-short rate, side by side and never folded together.
 * 3. **Finishes awaiting a verdict** — chains that executed a finish with no
 *    label and no cleared T+24 h re-check on their newest finish or after it,
 *    oldest first: Phase 0's clause 2 cannot pass while any remain.
 * 4. **The escalation queue** — every chain that escalated, unlabelled first,
 *    each with "The agent could have done it" (A) and "Reserved, correctly"
 *    (B).
 * 5. **The full ledger** — filtered by class, mode, verb and unlabelled-only,
 *    50 chains a page, a one-click class label on every row.
 *
 * Every write disables every label button until the re-read after it has
 * landed, then shows its outcome where it was made. Every read that failed
 * before answering reads UNKNOWN — never a zero, never an empty list.
 * The derivations are pure and pinned in `_lib/overlordLedger.test.ts`.
 */

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { HealthStrip, RefreshButton } from "@/components/console";
import type {
  OverlordInterventionEntry,
  OverlordLabelBody,
} from "@/lib/api/operations/overlordInterventions";
import { EscalationQueue } from "./_components/EscalationQueue";
import { FinishesSection } from "./_components/FinishesSection";
import { HeadlineTiles } from "./_components/HeadlineTiles";
import { LedgerSection } from "./_components/LedgerSection";
import { useLabelWrites } from "./_hooks/useLabelWrites";
import {
  useChainSet,
  useLedgerPage,
  useStopShortDocument,
} from "./_hooks/useLedgerReads";
import {
  DEFAULT_LEDGER_FILTERS,
  FULL_LEDGER_QUERY,
  agreementHeadline,
  clauseOccurrences,
  clearedChains,
  deriveLedgerHealth,
  escalationQueue,
  escalationVerdict,
  falseFinishHeadline,
  hasFalseFinish,
  isEscalation,
  isExecutedFinish,
  ledgerQuery,
  needsVerdict,
  recheckClearedFinishes,
  type AgreementHeadline,
  type FalseFinishHeadline,
  type LedgerFilters,
  type LedgerSectionId,
} from "./_lib/overlordLedger";

/** A stable empty gap list, for the time before the ledger has answered. */
const NO_GAPS: readonly string[] = [];

export default function CoordOverlordLedgerPage() {
  const chains = useChainSet(FULL_LEDGER_QUERY);
  const stopShort = useStopShortDocument();
  const [filters, setFilters] = useState<LedgerFilters>(DEFAULT_LEDGER_FILTERS);
  const [offset, setOffset] = useState(0);
  const query = useMemo(() => ledgerQuery(filters, offset), [filters, offset]);
  const ledger = useLedgerPage(query);

  const { reload: reloadChains } = chains;
  const { reload: reloadLedger } = ledger;
  const { reload: reloadStopShort } = stopShort;

  /** Everything a label can move. */
  const reread = useCallback(async () => {
    await Promise.all([reloadChains(), reloadLedger()]);
  }, [reloadChains, reloadLedger]);

  const refresh = useCallback(async () => {
    await Promise.all([reread(), reloadStopShort()]);
  }, [reread, reloadStopShort]);

  const writes = useLabelWrites(reread);
  const { write } = writes;
  const labelFrom = useCallback(
    (section: LedgerSectionId) =>
      (entry: OverlordInterventionEntry, body: OverlordLabelBody) => {
        void write(section, entry, body);
      },
    [write]
  );

  const changeFilters = useCallback((next: LedgerFilters) => {
    setFilters(next);
    setOffset(0);
  }, []);

  const chainSet = chains.set;
  const ledgerPage = ledger.page;
  const gaps = chainSet?.gaps ?? NO_GAPS;

  // Every derived set reads the one full-ledger set, never the ledger
  // section's filtered page, so no count moves with the section's filters.
  const finishes = useMemo(
    () => (chainSet ? chainSet.entries.filter(isExecutedFinish) : null),
    [chainSet]
  );
  const escalations = useMemo(
    () => (chainSet ? chainSet.entries.filter(isEscalation) : null),
    [chainSet]
  );
  const cleared = useMemo(
    () => clearedChains(chainSet?.entries ?? []),
    [chainSet]
  );
  const awaiting = useMemo(
    () => (finishes ? needsVerdict(finishes, cleared) : null),
    [finishes, cleared]
  );
  const falseFinished = useMemo(
    () => (finishes ? finishes.filter(hasFalseFinish) : null),
    [finishes]
  );
  const queue = useMemo(
    () => (escalations ? escalationQueue(escalations) : null),
    [escalations]
  );
  const occurrences = useMemo(
    () => clauseOccurrences(escalations ?? []),
    [escalations]
  );

  // A headline is UNKNOWN on a failed latest read, even over a last good
  // answer: a number that may no longer hold is not published as one.
  const failedWhy = `the latest read of the ledger failed (${chains.failure ?? "no reason given"})`;
  const agreement: AgreementHeadline | null = chains.failed
    ? { kind: "unknown", why: failedWhy }
    : escalations
      ? agreementHeadline(escalations, gaps)
      : null;
  const falseFinish: FalseFinishHeadline | null = chains.failed
    ? { kind: "unknown", why: failedWhy }
    : finishes
      ? falseFinishHeadline(finishes, gaps)
      : null;

  const health = deriveLedgerHealth({
    chains,
    ledger,
    stopShort,
    awaiting: awaiting ? awaiting.length : null,
    clearedFinishes: finishes
      ? recheckClearedFinishes(finishes, cleared)
      : null,
    executedFinishes: finishes ? finishes.length : null,
    escalationCount: escalations ? escalations.length : null,
    unlabelledEscalations: escalations
      ? escalations.filter((e) => escalationVerdict(e) === null).length
      : null,
    chainGaps: gaps,
    ledgerTotal: ledgerPage?.total_matching ?? null,
  });

  return (
    <div
      className="p-3 sm:p-6 space-y-4"
      data-testid="coord-overlord-ledger-page"
    >
      <HealthStrip
        level={health.level}
        headline={health.headline}
        detail={health.detail}
        badges={health.badges}
        data-testid="coord-overlord-ledger-health"
      />

      <div className="flex flex-wrap items-center gap-3">
        <RefreshButton
          onRefresh={refresh}
          label="Refresh the ledger"
          title="Re-reads the whole ledger, the ledger page and the stop-short-rate document now"
          data-testid="overlord-ledger-refresh"
        />
        <Link
          href="/admin/coord/overlord/flow"
          className="text-xs text-primary underline-offset-4 hover:underline"
        >
          Session flow
        </Link>
        <Link
          href="/admin/coord/overlord/label"
          className="text-xs text-primary underline-offset-4 hover:underline"
        >
          Label an intervention by id
        </Link>
      </div>

      <HeadlineTiles
        agreement={agreement}
        falseFinish={falseFinish}
        stopShort={stopShort.reading}
        stopShortFailure={stopShort.failed ? stopShort.failure : null}
      />

      <FinishesSection
        read={chains}
        awaiting={awaiting}
        falseFinished={falseFinished}
        busy={writes.busy}
        outcome={writes.outcomes.finishes}
        onLabel={labelFrom("finishes")}
      />

      <EscalationQueue
        read={chains}
        queue={queue}
        occurrences={occurrences}
        busy={writes.busy}
        outcome={writes.outcomes.escalations}
        onLabel={labelFrom("escalations")}
      />

      <LedgerSection
        read={ledger}
        filters={filters}
        onFiltersChange={changeFilters}
        offset={offset}
        onOffsetChange={setOffset}
        busy={writes.busy}
        outcome={writes.outcomes.ledger}
        onLabel={labelFrom("ledger")}
      />
    </div>
  );
}
