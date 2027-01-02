"use client";

import Link from "next/link";
import type { Look } from "../_lib/decisionRecord";
import { shortId } from "../_lib/lineWords";
import type { Line } from "../_lib/lists";
import type { Entry } from "../_rules/_lib/ruleModel";
import { LINK, noteHref } from "../_shared/links";
import { DecidedBy } from "./DecidedBy";
import { Fact } from "./Fact";
import { RecordedItems } from "./RecordedItems";

/** What the run wrote down about its decision. What is missing is said at the end. */
export function LookFacts({
  line,
  look,
  comments,
  now,
}: {
  line: Line;
  look: Look;
  comments: readonly Entry[];
  now: number;
}) {
  const { reason, deeds, items, message, notFinished, decidedBy } = look;
  const notes = line.moves === "note" ? look.notes : [];
  return (
    <>
      {reason && (
        <Fact label="Why">
          <p className="whitespace-pre-line">{reason}</p>
        </Fact>
      )}
      {deeds.length > 0 && (
        <Fact label="What it did">
          <RecordedItems
            moreId={`overlord-activity-more-deeds-${line.id}`}
            items={deeds}
            now={now}
          />
        </Fact>
      )}
      {items.length > 0 && (
        <Fact label="What it found">
          <RecordedItems
            moreId={`overlord-activity-more-items-${line.id}`}
            items={items}
            now={now}
          />
        </Fact>
      )}
      {line.message && (
        <Fact label="What it wrote">
          {line.message.text && message ? (
            <blockquote className="border-l-2 border-border pl-3 whitespace-pre-line">
              {message}
            </blockquote>
          ) : (
            <p>The text is not in the record.</p>
          )}
        </Fact>
      )}
      {notFinished && (
        <Fact label="Not marked finished">
          <p className="whitespace-pre-line">
            {/\s/.test(notFinished)
              ? notFinished
              : `The record says only “${notFinished}”.`}
          </p>
        </Fact>
      )}
      {decidedBy && (
        <Fact label="Decided by">
          <DecidedBy decided={decidedBy} look={look} yours={comments} />
        </Fact>
      )}
      {notes.length > 0 && (
        <Fact label="Written down in">
          <ul className="space-y-1">
            {notes.map((id) => (
              <li key={id}>
                {id === shortId(id) ? (
                  `Note ${id}`
                ) : (
                  <Link href={noteHref(id)} className={LINK}>
                    Note {shortId(id)}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </Fact>
      )}
    </>
  );
}
