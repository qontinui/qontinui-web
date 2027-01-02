"use client";

import Link from "next/link";
import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";
import type { NoRuleCase } from "@/lib/api/operations/overlordActivity";
import { ShowMore } from "../../_components/ShowMore";
import { useShowMore } from "../../_hooks/useShowMore";
import { sessionHref, sessionName } from "../../_lib/lineWords";
import { clock } from "../../_lib/words";
import { ActionButton } from "../../_shared/ActionButton";
import { LINK } from "../../_shared/links";
import { ADDING } from "../_hooks/useRuleDesk";
import type { RulesPage } from "../_hooks/useRulesPage";
import { NEW } from "../_lib/place";
import { formForCase } from "../_lib/ruleForm";
import { casesSentence } from "../_lib/stateLine";

const FIRST = 15;

/** What no rule fitted: what was missing, in which session, and "Write a rule". */
export function CasesWithoutRule({
  cases,
  page: { now, rules, use, place, go, desk },
}: {
  cases: readonly NoRuleCase[];
  page: RulesPage;
}) {
  const { shown, label, more } = useShowMore(cases.length, FIRST);
  return (
    <section aria-label="Cases without a rule" className="space-y-1.5">
      <p className="text-sm text-muted-foreground">
        {casesSentence(cases, use)}
      </p>
      <ul className="space-y-1">
        {cases.slice(0, shown).map(({ id, missing, session, at }) => {
          const href = sessionHref(session);
          return (
            <li
              key={id}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-border bg-card/30 px-3 py-1 text-[13px] leading-4"
            >
              <div className="min-w-0 flex-1 basis-60 break-words">
                <p>{missing}</p>
                <p className="text-xs text-muted-foreground">
                  {href ? (
                    <Link href={href} className={LINK}>
                      {sessionName(session)}
                    </Link>
                  ) : (
                    sessionName(session)
                  )}
                  , {clock(at, now)}
                </p>
              </div>
              <CoordAdminOnly>
                <ActionButton
                  id={`overlord-rules-write-${id}`}
                  label="Write a rule"
                  does="Opens the form for a new rule with this case in it."
                  effect="read"
                  className="h-7 px-2 text-xs"
                  onPress={() => {
                    const form = formForCase({ id, missing }, rules.entries);
                    desk.begin(ADDING, { doing: "edit", form });
                    go({ heading: place.heading, add: NEW });
                  }}
                />
              </CoordAdminOnly>
            </li>
          );
        })}
      </ul>
      <ShowMore id="overlord-rules-more-cases" label={label} onMore={more} />
    </section>
  );
}
