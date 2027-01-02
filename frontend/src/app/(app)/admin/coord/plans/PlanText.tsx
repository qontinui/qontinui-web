"use client";

/**
 * A plan's text, wherever a page shows one. Plans open with the record agents
 * keep of their checks, often a whole screen of hashes: that block is one line
 * here, and one press shows it. What it says waits for the operator stays out.
 */

import { MarkdownView } from "@/components/overview/MarkdownView";
import { planText, planTitle } from "./planList";
import { recordLine, splitRecord } from "./planRecord";

function Markdown({ children }: { children: string }) {
  return (
    <MarkdownView
      className="prose-sm break-words"
      headingOffset={2}
      liveBlocks={false}
    >
      {children}
    </MarkdownView>
  );
}

export function PlanText({
  body,
  title,
  fold = true,
}: {
  body: string;
  title: string;
  /** Off for a document that is no plan: what it opens with is its own text. */
  fold?: boolean;
}) {
  const text = planText(body, planTitle(title, ""));
  const { record, rest } = fold
    ? splitRecord(text)
    : { record: null, rest: text };
  if (record === null) return <Markdown>{rest}</Markdown>;
  const { status, said, waiting, namesOperator } = recordLine(
    record,
    new Date()
  );
  return (
    <>
      <details
        className="group mb-3 text-sm text-muted-foreground"
        data-testid="plan-text-record"
      >
        <summary className="w-fit cursor-pointer">
          {status !== "" && (
            <span className="text-foreground">
              {status}
              {!status.endsWith("…") && "."}{" "}
            </span>
          )}
          {said} {namesOperator && "It mentions the operator. "}
          <span className="underline underline-offset-2">
            <span className="group-open:hidden">Show the record</span>
            <span className="hidden group-open:inline">Hide the record</span>
          </span>
        </summary>
        <div className="mt-2">
          <Markdown>{record.markdown}</Markdown>
        </div>
      </details>
      {waiting.length > 0 && (
        <div
          className="mb-3 space-y-1 text-sm [overflow-wrap:anywhere]"
          data-testid="plan-text-waiting"
        >
          <p>The record says about the operator:</p>
          <ul className="list-disc space-y-1 pl-5">
            {waiting.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </div>
      )}
      <Markdown>{rest}</Markdown>
    </>
  );
}
