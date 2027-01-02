"use client";

import Link from "next/link";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import { buttonVariants } from "@/components/ui/button";
import { sessionHref } from "../_lib/lineWords";
import { isUnasked, type Line } from "../_lib/lists";
import { LINK, questionHref } from "../_shared/links";
import { Fact } from "./Fact";

/** What waits for you, question by question, and where you answer it. */
export function ToDecide({ line }: { line: Line }) {
  const unasked = isUnasked(line);
  // A follow-up can leave a question with you, too.
  if (!unasked && line.questions.length === 0) return null;
  const href = sessionHref(line.session);
  return (
    <Fact label="To decide">
      {unasked ? (
        <p>
          No question for you is on record.{" "}
          {href ? (
            <Link href={href} className={LINK}>
              Open the session
            </Link>
          ) : (
            "Open the session"
          )}{" "}
          and write your decision there.
        </p>
      ) : (
        <ul className="space-y-3">
          {line.questions.map(({ id, text, recommendation }) => (
            <li key={id} className="space-y-1">
              <p>{text ?? "The question could not be read here."}</p>
              {recommendation && (
                <p className="text-muted-foreground">
                  Recommended: {recommendation}
                </p>
              )}
              <CoordAdminOnly>
                <Link
                  href={questionHref(id)}
                  className={buttonVariants({ size: "sm" })}
                >
                  Answer
                </Link>
              </CoordAdminOnly>
            </li>
          ))}
        </ul>
      )}
    </Fact>
  );
}
