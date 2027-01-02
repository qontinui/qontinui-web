"use client";

import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import { RecordDetail } from "@/components/console";
import { Fact } from "../../_components/Fact";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { useFocusBack } from "../../_shared/useFocusBack";
import type { TrainingPage } from "../_hooks/useTrainingPage";
import { CommentActions } from "./CommentActions";
import { CommentFacts } from "./CommentFacts";
import { CommentForm } from "./CommentForm";
import { DeleteQuestion } from "./DeleteQuestion";
import { Disagreement } from "./Disagreement";
import { LastChange } from "./LastChange";

/** Everything about one comment, and what you can do with it. */
export function OpenedComment({
  comment,
  page,
}: {
  comment: Entry;
  page: TrainingPage;
}) {
  const { comments, writes, writing } = page;
  const work = writing.workOn(comment.id);
  const form = work?.doing === "edit" ? work.form : null;
  const outcome =
    writes.outcome?.id === comment.id ? writes.outcome.result : null;
  const next = useFocusBack(work !== null || comments.busy, outcome !== null);
  const actions = <CommentActions comment={comment} page={page} />;
  return (
    // On the ground of the detail, a field or button edged in `--input` has none.
    <div className="@container/opened [--input:var(--border)]">
      <RecordDetail
        data-testid={`overlord-training-opened-${comment.id}`}
        why={
          form ? (
            <CommentForm form={form} page={page} />
          ) : (
            <CommentFacts comment={comment} page={page} />
          )
        }
        problems={!form && <Disagreement comment={comment} page={page} />}
        actions={
          !form && (
            <CoordAdminOnly fallback={actions}>
              <div ref={next} tabIndex={-1} className="space-y-3 outline-none">
                <p role="status" className="max-w-prose empty:hidden">
                  {outcome?.message}
                </p>
                {work?.doing === "delete" ? (
                  <DeleteQuestion
                    comment={comment}
                    reason={work.reason}
                    page={page}
                  />
                ) : (
                  actions
                )}
              </div>
            </CoordAdminOnly>
          )
        }
        history={
          !form && (
            <Fact label="Last change">
              <LastChange comment={comment} page={page} />
            </Fact>
          )
        }
        raw={
          <p className="font-mono text-[10px] break-all text-muted-foreground/60">
            {[
              `comment ${comment.id}`,
              ...comment.sessions.map((session) => `session ${session}`),
              ...comment.decisions.map((decision) => `decision ${decision}`),
              ...comment.notes.map((note) => `note ${note}`),
            ].join(" · ")}
          </p>
        }
      />
    </div>
  );
}
