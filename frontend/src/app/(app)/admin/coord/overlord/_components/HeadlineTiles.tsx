"use client";

/**
 * The three headlines, side by side and never folded into one another:
 *
 * - **Agreement** — the share of overlord escalations labelled "the agent
 *   could have done it". It should fall over time. Below
 *   `AGREEMENT_MIN_LABELS` labels it reads `insufficient`, not a number.
 * - **False finishes** — its sibling: executed finishes coord's metric
 *   counts as false (labelled a false finish, of any class, or found false
 *   by the audit), over every executed finish, beside how many of them an
 *   audit or a label has reviewed (coord's `overlord_audited_finish_total`).
 * - **Stop-short rate** — the SERVED document's state, beside (never instead
 *   of) the two above. This page computes no number for it.
 *
 * Each tile is a heading over a `StatCluster`, the composition the session
 * flow page's tiles use, so no tile component is minted (§6.4).
 */

import type { ReactNode } from "react";
import Link from "next/link";
import { StatCluster, type Stat } from "@/components/console";
import {
  AGREEMENT_MIN_LABELS,
  STOP_SHORT_HREF,
  UNKNOWN,
  agreementWords,
  type AgreementHeadline,
  type FalseFinishHeadline,
  type StopShortReading,
} from "../_lib/overlordLedger";

const READING_TITLE = "reading — nothing has answered yet";

function Tile({
  title,
  stats,
  children,
  testId,
}: {
  title: string;
  stats: Stat[];
  children: ReactNode;
  testId: string;
}) {
  return (
    <section className="space-y-1.5" data-testid={testId}>
      <h2 className="m-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {title}
      </h2>
      <StatCluster stats={stats} />
      <div className="space-y-1 text-[11px] text-muted-foreground">
        {children}
      </div>
    </section>
  );
}

function agreementStats(h: AgreementHeadline | null): Stat[] {
  if (h === null) {
    return [
      {
        key: "share",
        label: "could have done it",
        value: null,
        title: READING_TITLE,
        "data-testid": "overlord-ledger-agreement-value",
      },
    ];
  }
  const words = agreementWords(h);
  return [
    {
      key: "share",
      label: "could have done it",
      value: words.value,
      tone: h.kind === "unknown" ? "warning" : "default",
      title:
        h.kind === "unknown"
          ? `UNKNOWN — ${h.why}`
          : h.kind === "insufficient"
            ? `fewer than ${AGREEMENT_MIN_LABELS} labelled escalations, so no share is published yet`
            : "escalations labelled A, over escalations labelled A, B or E, each read through coord's mapping of legacy letters",
      "data-testid": "overlord-ledger-agreement-value",
    },
    {
      key: "labels",
      label: "labels",
      value: words.counts,
      "data-testid": "overlord-ledger-agreement-labels",
    },
  ];
}

function falseFinishStats(h: FalseFinishHeadline | null): Stat[] {
  return [
    {
      key: "false",
      label: "false finishes",
      value:
        h === null
          ? null
          : h.kind === "unknown"
            ? UNKNOWN
            : `${h.falseFinishes} of ${h.executed}`,
      tone: h?.kind === "unknown" ? "warning" : "default",
      title:
        h === null
          ? READING_TITLE
          : h.kind === "unknown"
            ? `UNKNOWN — ${h.why}`
            : "executed live finishes whose current finish label is a false finish (of any class), or whose newest audit found one, over every executed live finish",
      "data-testid": "overlord-ledger-false-finish-value",
    },
    {
      key: "reviewed",
      label: "reviewed",
      value:
        h === null
          ? null
          : h.kind === "unknown"
            ? UNKNOWN
            : `${h.reviewed} of ${h.executed}`,
      tone: h?.kind === "unknown" ? "warning" : "muted",
      title:
        h === null
          ? READING_TITLE
          : h.kind === "unknown"
            ? `UNKNOWN — ${h.why}`
            : "executed live finishes an audit or a label has looked at (coord's overlord_audited_finish_total). A finish nobody reviewed counts as not false, so read the false-finish count against this one",
      "data-testid": "overlord-ledger-false-finish-reviewed",
    },
  ];
}

function stopShortStats(
  reading: StopShortReading | null,
  failure: string | null
): Stat[] {
  const pending = reading === null && failure === null;
  return [
    {
      key: "value",
      label: "stop-short rate",
      value: pending ? null : UNKNOWN,
      tone: pending ? "default" : "warning",
      title: pending
        ? READING_TITLE
        : reading
          ? `UNKNOWN — ${reading.reason}`
          : `UNKNOWN — the document could not be read: ${failure}`,
      "data-testid": "overlord-ledger-stop-short-value",
    },
    {
      key: "baseline",
      label: "baseline",
      // "none" is a baseline the document declares null. A document that
      // could not be read declares nothing, so its baseline is UNKNOWN.
      value: reading
        ? reading.sourceKind === "unreadable"
          ? UNKNOWN
          : (reading.baseline ?? "none")
        : null,
      tone: "muted",
      title:
        reading?.sourceKind === "unreadable"
          ? `UNKNOWN — ${reading.reason}`
          : reading?.baselineAsOf
            ? `as of ${reading.baselineAsOf}`
            : undefined,
      "data-testid": "overlord-ledger-stop-short-baseline",
    },
    {
      key: "source",
      label: "source",
      value: reading ? reading.sourceKind : null,
      tone: "muted",
      "data-testid": "overlord-ledger-stop-short-source",
    },
  ];
}

export function HeadlineTiles({
  agreement,
  falseFinish,
  stopShort,
  stopShortFailure,
}: {
  /** `null` while the ledger has not answered. */
  agreement: AgreementHeadline | null;
  /** `null` while the ledger has not answered. */
  falseFinish: FalseFinishHeadline | null;
  stopShort: StopShortReading | null;
  /** Set when the latest document read failed; a reading an earlier read got still wins. */
  stopShortFailure: string | null;
}) {
  return (
    <div
      className="grid gap-4 md:grid-cols-3"
      data-testid="overlord-ledger-headlines"
    >
      <Tile
        title="Could have done it"
        stats={agreementStats(agreement)}
        testId="overlord-ledger-tile-agreement"
      >
        <p className="m-0">
          The share of overlord escalations the operator labelled &quot;the
          agent could have done it&quot;. It should fall over time.
        </p>
        <p className="m-0">
          Published beside, never instead of, the served stop-short rate.
        </p>
      </Tile>
      <Tile
        title="False finishes"
        stats={falseFinishStats(falseFinish)}
        testId="overlord-ledger-tile-false-finish"
      >
        <p className="m-0">
          Executed finishes labelled a false finish (&quot;it still owed
          work&quot;, or A or B on the finish) or found false by the audit, over
          every executed finish, beside how many of them an audit or a label has
          reviewed: an unreviewed finish counts as not false. A sibling of the
          share beside it, never folded into it.
        </p>
      </Tile>
      <Tile
        title="Stop-short rate (served)"
        stats={stopShortStats(stopShort, stopShortFailure)}
        testId="overlord-ledger-tile-stop-short"
      >
        <p className="m-0" data-testid="overlord-ledger-stop-short-reason">
          {stopShort
            ? `UNKNOWN — ${stopShort.reason}.`
            : stopShortFailure
              ? `UNKNOWN — the document could not be read: ${stopShortFailure}.`
              : "Reading the served document…"}
        </p>
        <Link
          href={STOP_SHORT_HREF}
          className="text-primary underline-offset-4 hover:underline"
          data-testid="overlord-ledger-stop-short-link"
        >
          Open the stop-short-rate document
        </Link>
      </Tile>
    </div>
  );
}
