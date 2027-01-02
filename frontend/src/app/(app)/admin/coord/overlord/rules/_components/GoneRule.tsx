"use client";

import { Panel } from "../../_shared/Panel";
import type { RulesPage } from "../_hooks/useRulesPage";
import { isUnsaved } from "../_lib/work";
import { AsItRead } from "./AsItRead";
import { KeptText } from "./KeptText";
import { OutcomeLine } from "./OutcomeLine";
import { RuleFormPanel } from "./RuleFormPanel";

/** In place of a rule that is not in the document any more: what is left of it. */
export function GoneRule({ id, page }: { id: string; page: RulesPage }) {
  const { place, desk } = page;
  const work = desk.workOn(id);
  return (
    <div className="text-sm">
      <Panel heading="The rule that this address names is not here any more.">
        {place.version !== null && (
          <AsItRead id={id} entry={null} version={place.version} page={page} />
        )}
        {work?.doing === "edit" && isUnsaved(work) ? (
          // What you wrote for it can only become a rule of its own now.
          <RuleFormPanel
            id={id}
            form={{ ...work.form, from: null }}
            page={page}
            onCancel={() => desk.work(id, null)}
          />
        ) : (
          <>
            {work && <KeptText id={id} work={work} page={page} />}
            <OutcomeLine id={id} page={page} />
          </>
        )}
      </Panel>
    </div>
  );
}
