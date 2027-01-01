"use client";

/**
 * The questions coord files by itself, grouped by what they report.
 *
 * One group per kind, small groups first, each with one sentence on what is
 * asked of the operator. A group of more than {@link OPEN_UP_TO} starts
 * closed: its count is in its heading, so closing it hides no signal.
 */

import Link from "next/link";
import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RecordDetail, RecordList, RowTime } from "@/components/console";
import { InboxRow } from "@/components/admin/coord/InboxRow";
import { AnswerLink, ChoiceList } from "@/components/admin/coord/QuestionRow";
import type { AgentQuestionRow } from "@/components/admin/coord/questionStatus";
import {
  LEFT_BEHIND_KIND,
  groupReports,
  readAutomaticReport,
  reportLine,
  type ReportGroup,
} from "@/components/admin/coord/questionInbox";

const OPEN_UP_TO = 10;

type OnOpen = (questionId: string) => void;

export function ReportGroups({
  reports,
  forceOpen,
  openKind,
  onOpen,
}: {
  reports: readonly AgentQuestionRow[];
  /** Show every row, e.g. while a search is narrowing them. */
  forceOpen: boolean;
  /** A group to start open: the one the operator came back to. */
  openKind: string | null;
  onOpen: OnOpen;
}) {
  return (
    <div className="space-y-4">
      {groupReports(reports).map((group) => (
        <Group
          key={group.kind}
          group={group}
          forceOpen={forceOpen}
          startOpen={group.kind === openKind}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

function Group({
  group,
  forceOpen,
  startOpen,
  onOpen,
}: {
  group: ReportGroup;
  forceOpen: boolean;
  startOpen: boolean;
  onOpen: OnOpen;
}) {
  // Null until the operator chooses, so a group that grows past the limit
  // between two reads does not keep a choice nobody made.
  const [chosen, setChosen] = useState<boolean | null>(startOpen ? true : null);
  const open = forceOpen || (chosen ?? group.rows.length <= OPEN_UP_TO);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section data-testid="coord-report-group" data-report-kind={group.kind}>
      <h2>
        <button
          type="button"
          aria-expanded={open}
          // While a search holds every group open there is nothing to toggle.
          aria-disabled={forceOpen}
          onClick={forceOpen ? undefined : () => setChosen(!open)}
          className="flex w-full items-start gap-2 text-left text-sm font-semibold"
        >
          <Chevron className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0">
            {group.title}{" "}
            <span className="font-mono text-xs font-normal text-muted-foreground">
              {group.rows.length}
            </span>
          </span>
        </button>
      </h2>
      <p className="mb-2 pl-6 text-xs text-muted-foreground">{group.ask}</p>
      {open && (
        <RecordList
          items={group.rows}
          itemKey={(q) => q.question_id}
          renderRow={(q, ctx) => (
            <ReportRow
              question={q}
              expanded={ctx.expanded}
              onToggle={ctx.onToggle}
              onOpen={onOpen}
            />
          )}
        />
      )}
    </section>
  );
}

function ReportRow({
  question,
  expanded,
  onToggle,
  onOpen,
}: {
  question: AgentQuestionRow;
  expanded: boolean;
  onToggle: () => void;
  onOpen: OnOpen;
}) {
  const line = reportLine(question);
  const report = readAutomaticReport(question);
  return (
    <InboxRow
      data-testid="coord-report-row"
      rowKey={question.question_id}
      text={line.label}
      title={question.question}
      aside={line.why && <span className="truncate">{line.why}</span>}
      time={<RowTime at={question.created_at ?? null} verb="Reported" />}
      action={<AnswerLink question={question} onOpen={onOpen} />}
      // A left-behind step stops nobody; the other kinds are a condition only
      // the operator can clear.
      attention={report?.kind === LEFT_BEHIND_KIND ? "none" : "author"}
      expanded={expanded}
      onToggle={onToggle}
    >
      <RecordDetail
        why={
          <p className="text-sm whitespace-pre-wrap break-words">
            {question.question}
          </p>
        }
        problems={
          <>
            <p className="text-sm break-words">
              <span className="text-muted-foreground">Recommended: </span>
              {report?.recommendation ?? "coord gave no recommendation"}
            </p>
            <ChoiceList question={question} />
          </>
        }
        actions={
          line.gateId && (
            <Button asChild variant="outline" size="sm">
              <Link href={`/admin/coord/gates?gate=${line.gateId}`}>
                Open the gate
              </Link>
            </Button>
          )
        }
        raw={
          <div className="font-mono text-[10px] text-muted-foreground/60 break-all">
            question {question.question_id}
          </div>
        }
      />
    </InboxRow>
  );
}
