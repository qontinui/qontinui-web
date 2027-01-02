"use client";

/**
 * The rounds behind the numbers: each `/triage-sessions` run in the window, and
 * on opening one, every tab it looked at and what it found. Reads coord's
 * pass ledger directly (`GET /coord/overlord/passes[/{pass_id}]`), so a number
 * on the page can be followed down to the rows that made it.
 *
 * It is its own read, separate from the flow payload the strip is derived from,
 * and only happens once the panel is opened: `CollapsiblePanel` unmounts its
 * children, and a pass's rows can run to thousands. A failure here says so in
 * here and does not touch the strip.
 */

import { useEffect, useRef, useState } from "react";
import { ListTree } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  CollapsiblePanel,
  RecordDetail,
  RecordList,
  RecordRow,
  RowTime,
} from "@/components/console";
import type { ActivityHours } from "@/lib/api/operations/overlordActivity";
import {
  fetchOverlordPass,
  fetchOverlordPasses,
} from "@/lib/api/operations/overlordFlow";
import { WINDOW_WORDS } from "../../_lib/stateLine";
import { NOT_KNOWN, counted, upperFirst } from "../../_lib/words";
import { atTime } from "../../_shared/atTime";
import { modeWords, scopeWords } from "../_lib/overlordFlowStatus";
import {
  passReason,
  passesQuery,
  readPassDetail,
  readPassList,
  rowCountMismatch,
  skippedWords,
  type PassDetail,
  type PassList,
  type PassSummary,
} from "../_lib/overlordPasses";
import { UNKNOWN_FORM, whyNotRead } from "../_lib/whyNotRead";
import { NARROW_ROW } from "./narrowRow";
import { PanelTitle } from "./PanelTitle";
import { useProject } from "../../_shared/useProject";
import { PassRows } from "./PassRows";

function PassDetailBody({
  passId,
  refreshNonce,
}: {
  passId: string;
  refreshNonce: number;
}) {
  const { pin } = useProject();
  const [detail, setDetail] = useState<PassDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const body = readPassDetail(await fetchOverlordPass(passId, pin));
        if (!live) return;
        if (body) setDetail(body);
        setError(body ? null : UNKNOWN_FORM);
      } catch (e) {
        if (live) setError(whyNotRead(e));
      }
    })();
    return () => {
      live = false;
    };
  }, [passId, pin, refreshNonce]);

  if (error && !detail) {
    return (
      <p
        className="text-xs text-muted-foreground italic m-0"
        data-testid="overlord-flow-pass-unknown"
      >
        Not known: the tabs of this round could not be read. {error}
      </p>
    );
  }
  if (!detail) {
    return (
      <p
        className="text-xs text-muted-foreground m-0"
        data-testid="overlord-flow-pass-reading"
      >
        Reading the tabs of this round…
      </p>
    );
  }
  const mismatch = rowCountMismatch(detail);
  const now = Date.now();
  return (
    <RecordDetail
      why={
        <div className="space-y-1" data-testid="overlord-flow-pass-meta">
          {error && (
            <p
              className="text-xs text-amber-600 dark:text-amber-400 m-0"
              data-testid="overlord-flow-pass-stale"
            >
              The last refresh failed, so this may no longer hold. {error}
            </p>
          )}
          <p className="text-[13px] text-foreground/85 m-0">
            {upperFirst(scopeWords(detail.scope))}, {modeWords(detail.mode)}.
            Started {atTime(detail.startedAt, now)};{" "}
            {detail.endedAt
              ? `ended ${atTime(detail.endedAt, now)}`
              : "when it ended is not known"}
            .
          </p>
          <p
            className="text-xs text-muted-foreground m-0"
            data-testid="overlord-flow-pass-skipped"
          >
            {skippedWords(detail)}
          </p>
          {mismatch && (
            <p
              className="text-xs text-amber-600 dark:text-amber-400 m-0"
              data-testid="overlord-flow-pass-mismatch"
            >
              {mismatch}
            </p>
          )}
        </div>
      }
      actions={
        detail.rows.length === 0 ? (
          <p
            className="text-xs text-muted-foreground m-0"
            data-testid="overlord-flow-pass-no-rows"
          >
            No tab is recorded for this round.
          </p>
        ) : (
          <PassRows rows={detail.rows} />
        )
      }
      raw={
        <p className="m-0 font-mono text-[10px] text-muted-foreground/60 break-all">
          {[
            `round ${detail.passId}`,
            `computer ${detail.deviceId ?? NOT_KNOWN}`,
            `runner port ${detail.runnerPort ?? NOT_KNOWN}`,
            `runner build ${detail.runnerBuild ?? NOT_KNOWN}`,
            `triage-sessions.py ${detail.triageVersion ?? NOT_KNOWN}`,
            `exit code ${detail.exitCode ?? NOT_KNOWN}`,
            `steps left out: ${detail.skippedSteps?.join(", ") ?? NOT_KNOWN}`,
          ].join(" · ")}
        </p>
      }
    />
  );
}

function PassRecordRow({
  pass,
  expanded,
  onToggle,
  refreshNonce,
}: {
  pass: PassSummary;
  refreshNonce: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <RecordRow
      data-testid="overlord-flow-pass"
      className={NARROW_ROW}
      rowKey={pass.passId}
      expanded={expanded}
      onToggle={onToggle}
      identity={
        <span className="font-sans text-[11px]">{scopeWords(pass.scope)}</span>
      }
      label={<span>{modeWords(pass.mode)}</span>}
      status={
        <Badge variant="outline" className="text-[11px]">
          {counted(pass.rowCount, "tab", "tabs")}
        </Badge>
      }
      reason={passReason(pass)}
      reasonTestId="overlord-flow-pass-reason"
      time={<RowTime at={pass.startedAt} verb="Started" />}
    >
      <PassDetailBody passId={pass.passId} refreshNonce={refreshNonce} />
    </RecordRow>
  );
}

function PassesList({
  hours,
  refreshNonce,
}: {
  hours: ActivityHours;
  refreshNonce: number;
}) {
  const { pin } = useProject();
  const [list, setList] = useState<PassList | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Only the newest read may land. */
  const reqRef = useRef(0);
  const words = `the last ${WINDOW_WORDS[hours]}`;

  useEffect(() => {
    const req = ++reqRef.current;
    void (async () => {
      try {
        const body = readPassList(
          await fetchOverlordPasses(passesQuery(hours, Date.now()), pin)
        );
        if (reqRef.current !== req) return;
        if (body) setList(body);
        setError(body ? null : UNKNOWN_FORM);
      } catch (e) {
        if (reqRef.current === req) setError(whyNotRead(e));
      }
    })();
    return () => {
      // Unmounting (the panel closed) means nothing may land afterwards.
      reqRef.current += 1;
    };
  }, [hours, pin, refreshNonce]);

  if (error && !list) {
    return (
      <p
        className="text-sm text-muted-foreground italic m-0"
        data-testid="overlord-flow-passes-unknown"
      >
        Not known: the rounds could not be read. {error}
      </p>
    );
  }
  const cut =
    list?.truncated === true
      ? `Only the newest ${list.passes.length}${list.total === undefined ? "" : ` of ${list.total}`} rounds in ${words} are listed.`
      : list && list.truncated === undefined
        ? "It is not known whether this list is complete."
        : null;
  return (
    <div className="space-y-1">
      {error && (
        <p
          className="text-xs text-amber-600 dark:text-amber-400 m-0"
          data-testid="overlord-flow-passes-stale"
        >
          The last refresh failed, so this may no longer hold. {error}
        </p>
      )}
      {cut && (
        <p
          className="text-xs text-muted-foreground m-0"
          data-testid="overlord-flow-passes-cut"
        >
          {cut}
        </p>
      )}
      <RecordList
        items={list?.passes ?? []}
        itemKey={(p) => p.passId}
        loaded={list !== null}
        skeletonRows={3}
        renderRow={(p, ctx) => (
          <PassRecordRow
            pass={p}
            expanded={ctx.expanded}
            onToggle={ctx.onToggle}
            refreshNonce={refreshNonce}
          />
        )}
        empty={
          <p
            className="text-sm text-muted-foreground italic m-0"
            data-testid="overlord-flow-passes-empty"
          >
            No round in {words}.
          </p>
        }
      />
    </div>
  );
}

export function PassesPanel({
  hours,
  refreshNonce,
}: {
  hours: ActivityHours;
  /** Bumped by the page's refresh, which should re-read this list as well. */
  refreshNonce: number;
}) {
  return (
    <CollapsiblePanel
      title={<PanelTitle>Rounds</PanelTitle>}
      titleAs="h2"
      icon={<ListTree className="h-4 w-4 text-muted-foreground" aria-hidden />}
      summary={
        <span className="text-xs normal-case tracking-normal text-muted-foreground">
          each round and the tabs it looked at
        </span>
      }
      defaultOpen={false}
      storageKey="coord-overlord-flow-passes-open"
      data-testid="overlord-flow-passes"
    >
      {/* Keyed: a new window owns nothing the old one read. */}
      <PassesList key={hours} hours={hours} refreshNonce={refreshNonce} />
    </CollapsiblePanel>
  );
}
