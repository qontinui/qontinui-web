"use client";

/**
 * What the agent recommends, read when a row is opened.
 *
 * coord's list answers omit `recommendation`, `if_overturned` and `shape`;
 * only the single-question read serves them. Mounted by an open row, so it is
 * one read per row the operator opens and none for the list.
 */

import { useEffect, useState } from "react";
import { fetchAgentQuestion } from "@/lib/api/operations/agentQuestions";
import {
  deriveQuestionForkShape,
  type AgentQuestionRow,
  type QuestionForkShape,
} from "@/components/admin/coord/questionStatus";

type Read =
  | { state: "reading" }
  | { state: "failed" }
  | { state: "read"; shape: QuestionForkShape };

export function QuestionRecommendation({ questionId }: { questionId: string }) {
  const [read, setRead] = useState<Read>({ state: "reading" });

  useEffect(() => {
    let current = true;
    setRead({ state: "reading" });
    fetchAgentQuestion(questionId).then(
      (body) => {
        if (!current) return;
        const row = body as Partial<AgentQuestionRow> | null;
        setRead(
          row?.question_id === questionId
            ? { state: "read", shape: deriveQuestionForkShape(row) }
            : { state: "failed" }
        );
      },
      () => {
        if (current) setRead({ state: "failed" });
      }
    );
    return () => {
      current = false;
    };
  }, [questionId]);

  const fork =
    read.state === "read" && read.shape.kind === "fork" ? read.shape : null;
  return (
    <div className="text-sm" data-testid="coord-question-row-recommendation">
      {fork ? (
        <>
          <p className="break-words">
            <span className="text-muted-foreground">Recommended: </span>
            {fork.recommendation}
          </p>
          {fork.ifOverturned && (
            <p className="break-words">
              <span className="text-muted-foreground">
                If you choose otherwise:{" "}
              </span>
              {fork.ifOverturned}
            </p>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {read.state === "reading"
            ? "Reading the recommendation…"
            : read.state === "read" && read.shape.kind === "open"
              ? "The agent gave no recommendation."
              : "The recommendation could not be read."}
        </p>
      )}
    </div>
  );
}
