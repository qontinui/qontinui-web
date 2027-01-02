"use client";

import type { RefObject } from "react";
import { RecordDetail } from "@/components/console";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { useFocusBack } from "../../_shared/useFocusBack";
import type { RulesPage } from "../_hooks/useRulesPage";
import { fits } from "../_lib/work";
import type { Work } from "../_lib/work";
import { AsItRead } from "./AsItRead";
import { KeptText } from "./KeptText";
import { OpenedDeleted } from "./OpenedDeleted";
import { OpenedRule } from "./OpenedRule";
import { OpenedSuggestion } from "./OpenedSuggestion";
import { RuleFormPanel } from "./RuleFormPanel";

/** What the parts of an opened line get. */
export interface Opened {
  entry: Entry;
  /** What you are doing with it, where that has a place of its own. */
  work: Work | null;
  /** Gets the focus when that is done. */
  next: RefObject<HTMLDivElement | null>;
  page: RulesPage;
}

const PARTS = {
  in_force: OpenedRule,
  suggested: OpenedSuggestion,
  deleted: OpenedDeleted,
};

/** What an opened line shows: a rule in force, a suggestion, or a deleted rule. */
export function OpenedEntry({
  entry,
  page,
}: {
  entry: Entry;
  page: RulesPage;
}) {
  const { place, desk } = page;
  const { id, state } = entry;
  const begun = desk.workOn(id);
  const work = begun && fits(begun, state) ? begun : null;
  const next = useFocusBack(work !== null, desk.outcomeOf(id) !== null);
  const Part = PARTS[state];
  return (
    // On the ground of the detail, a field or button edged in `--input` has none.
    <div className="[--input:var(--border)]">
      <RecordDetail
        data-testid={`overlord-rules-opened-${id}`}
        why={
          <>
            {/* The address names a version only together with the rule. */}
            {id === place.rule && place.version !== null && (
              <AsItRead
                id={id}
                entry={entry}
                version={place.version}
                page={page}
              />
            )}
            {work?.doing === "edit" ? (
              <RuleFormPanel
                id={id}
                form={work.form}
                page={page}
                onCancel={() => desk.work(id, null)}
              />
            ) : (
              <>
                {begun && !work && (
                  <KeptText id={id} work={begun} page={page} />
                )}
                <Part entry={entry} work={work} next={next} page={page} />
              </>
            )}
          </>
        }
        raw={
          <p className="font-mono text-[10px] break-all text-muted-foreground/60">
            rule {id}
          </p>
        }
      />
    </div>
  );
}
