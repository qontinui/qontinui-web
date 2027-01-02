/** How far plans got that are asked for by name. */
import { httpStatusOf } from "@/components/admin/coord/httpStatus";
import {
  fetchPlansProgress,
  MOST_SLUGS,
  type PlanRow,
} from "@/lib/api/operations/coordPlanProgress";
import type { HttpOptions } from "@/services/http-client";

export type NamedPlan =
  | { state: "read"; row: PlanRow }
  /** Coord knows no plan with this name. */
  | { state: "no_such_plan" }
  | { state: "not_read" };

export interface NamedPlans {
  plans: ReadonlyMap<string, NamedPlan>;
  /** Coord still reads how far some of them are. */
  reading: boolean;
  /** False when coord does not serve this read. */
  served: boolean;
  /** True when the plan library could not be asked what the plans say of
   *  themselves. */
  textsUnread?: boolean;
}

/** More names than one read takes are asked for in several. A read that fails
 *  leaves only its own plans unread. */
export async function readPlansByName(
  slugs: readonly string[],
  options: HttpOptions = {}
): Promise<NamedPlans> {
  const names = [...new Set(slugs)];
  const parts: string[][] = [];
  for (let i = 0; i < names.length; i += MOST_SLUGS)
    parts.push(names.slice(i, i + MOST_SLUGS));
  const answers = await Promise.all(
    parts.map((part) =>
      fetchPlansProgress({ slugs: part }, options).catch((err: unknown) =>
        httpStatusOf(err) === 404 ? "not_served" : "failed"
      )
    )
  );
  const plans = new Map<string, NamedPlan>(
    names.map((name) => [name, { state: "not_read" }])
  );
  for (const answer of answers) {
    if (typeof answer === "string") continue;
    for (const row of answer.plans) plans.set(row.slug, { state: "read", row });
    for (const name of answer.not_found ?? [])
      plans.set(name, { state: "no_such_plan" });
  }
  return {
    plans,
    reading: answers.some(
      (a) => typeof a !== "string" && a.progress_known.reading
    ),
    served: !answers.includes("not_served"),
    textsUnread: answers.some(
      (a) => typeof a !== "string" && a.document_status_read === false
    ),
  };
}

/** A plan that this answer could not read keeps what an earlier one said of
 *  it. `late` is true when one of them does. */
export function withEarlier(
  next: NamedPlans,
  earlier: NamedPlans | null
): NamedPlans & { late: boolean } {
  let late = false;
  const plans = new Map(next.plans);
  for (const [name, plan] of next.plans) {
    const before = earlier?.plans.get(name);
    if (plan.state !== "not_read" || before === undefined) continue;
    plans.set(name, before);
    late ||= before.state !== "not_read";
  }
  // What was true of the earlier rows is still true of those that stay.
  return {
    plans,
    late,
    served: next.served || late,
    reading: next.reading || (late && earlier?.reading === true),
    textsUnread: (late && earlier?.textsUnread) || next.textsUnread,
  };
}
