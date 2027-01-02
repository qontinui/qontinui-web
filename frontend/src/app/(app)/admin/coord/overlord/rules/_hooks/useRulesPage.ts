"use client";

/** Everything the Rules page reads and remembers, for the parts that show it. */

import { useCallback, useEffect, useRef, useState } from "react";
import { useActiveTenantCoordAdmin } from "@/components/admin/coord/CoordAdminOnly";
import { useVisiblePoll } from "@/components/admin/coord/useVisiblePoll";
import { useLeaveGuard } from "@/components/overview/editing/leave-guard";
import type {
  NoRuleCase,
  OverruledRule,
} from "@/lib/api/operations/overlordActivity";
import { useJump } from "../../_hooks/useJump";
import { useNow } from "../../_hooks/useNow";
import type { ChangesSince } from "../../_rules/_hooks/useChangesSince";
import { useNotReadYet } from "../../_rules/_hooks/useNotReadYet";
import type { NotReadYet } from "../../_rules/_hooks/useNotReadYet";
import { useOverlordDocument } from "../../_rules/_hooks/useOverlordDocument";
import type { DocumentView } from "../../_rules/_hooks/useOverlordDocument";
import { useRequestSessions } from "../../_rules/_hooks/useRequestSessions";
import type { RequestSession } from "../../_rules/_hooks/useRequestSessions";
import { stillDisagreeing } from "../../_rules/_lib/disagreement";
import { lastVersionRead } from "../../_rules/_lib/readByRuns";
import { COMMENTS_DOCUMENT, RULES_DOCUMENT } from "../../_rules/_lib/ruleModel";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { useThirtyDays } from "../../_shared/useActivity";
import type { ActivityView } from "../../_shared/useActivity";
import { useLastVisit } from "../../_shared/useLastVisit";
import { CHANGED, listOf, openCases } from "../_lib/lists";
import { entryElement, NEW } from "../_lib/place";
import type { Place } from "../_lib/place";
import { formFromComment } from "../_lib/ruleForm";
import { leaveQuestion } from "../_lib/ruleWords";
import { usePlace } from "./usePlace";
import { useRuleChanges } from "./useRuleChanges";
import { ADDING, useRuleDesk } from "./useRuleDesk";
import type { RuleDesk } from "./useRuleDesk";

const FIVE_MINUTES = 5 * 60_000;

export interface RulesPage {
  now: number;
  rules: DocumentView;
  comments: DocumentView;
  /** What the runs of the last 30 days did with the rules. */
  use: ActivityView;
  /** The rules that no run has read as they stand now. */
  notRead: NotReadYet;
  /** The comments of yours that decided against a rule, and still would. */
  overruled: OverruledRule[];
  /** The cases for which no rule was written yet, the newest first. */
  cases: NoRuleCase[];
  /** Where the session stands that took the change you asked for. */
  sessionOf: (rule: Entry) => RequestSession;
  /** The rules for which you asked for a change that no session has taken. */
  waiting: Entry[];
  /** Where the session of such a request stands could not be read. */
  requestsUnknown: boolean;
  /** The end of your last visit, and what changed since. */
  since: string | null;
  changes: ChangesSince;
  place: Place;
  go: (to: Partial<Place>) => void;
  /** Opens an entry where it stands now, and scrolls to it. */
  open: (entry: Entry) => void;
  /** What is searched for; the results take the place of the lists. */
  query: string;
  search: (query: string) => void;
  desk: RuleDesk;
  /** Opens what you wrote, by where the desk keeps it. */
  goOn: (id: string) => void;
  refresh: () => Promise<void>;
}

export function useRulesPage(): RulesPage {
  const now = useNow();
  const mayChange = useActiveTenantCoordAdmin();
  const { place: named, go } = usePlace();
  const place = mayChange ? named : { ...named, add: null };
  const jumpTo = useJump();
  const since = useLastVisit("rules");
  const rules = useOverlordDocument(RULES_DOCUMENT);
  const comments = useOverlordDocument(COMMENTS_DOCUMENT);
  const use = useThirtyDays();
  const changes = useRuleChanges(rules, since);
  const notRead = useNotReadYet(
    RULES_DOCUMENT,
    rules,
    use.activity ? lastVersionRead(use.activity.runs, "rule") : undefined
  );
  const requests = useRequestSessions(rules.entries);

  const [query, search] = useState("");
  const find = (id: string) => rules.entries.find((e) => e.id === id);
  const open = (entry: Entry) => {
    search("");
    go({ heading: listOf(entry, rules.layout), rule: entry.id });
    jumpTo(entryElement(entry.id));
  };
  // On a wide screen a rule stands open that the address does not name. Without a
  // name it would give way to the next one as soon as it leaves its list.
  const keep = (id: string) => {
    const entry = find(id);
    if (entry && place.rule === null && place.heading !== CHANGED) {
      go({ heading: listOf(entry, rules.layout), rule: id });
    }
  };
  const desk = useRuleDesk(rules, comments, open, keep);
  const titleOf = (id: string) => {
    const begun = desk.workOn(id);
    const from = begun?.doing === "edit" ? begun.form.from : null;
    return id === ADDING ? null : (find(id)?.title ?? from?.title ?? id);
  };
  useLeaveGuard(
    desk.unsaved.length > 0,
    leaveQuestion(desk.unsaved.map(titleOf))
  );

  const sessionOf = ({ request }: Entry) => requests.of(request);
  const asked = rules.entries.filter(
    (e) => e.state === "in_force" && e.request && e.id !== desk.asking
  );

  const rereadRules = rules.refresh;
  const rereadComments = comments.refresh;
  const askSessions = requests.again;
  const askChanges = changes.state === "failed" ? changes.again : undefined;
  const askRead = notRead.state === "failed" ? notRead.again : undefined;
  const reread = useCallback(
    () =>
      Promise.all([
        rereadRules(),
        rereadComments(),
        askSessions(),
        askChanges?.(),
        askRead?.(),
      ]),
    [rereadRules, rereadComments, askSessions, askChanges, askRead]
  );
  useVisiblePoll(reread, FIVE_MINUTES);

  // What the address asks for is done once, when the texts are there.
  const arrive = useRef<() => void>(undefined);
  arrive.current = () => {
    const entry = place.rule && find(place.rule);
    if (entry) {
      // With its heading in the address it stays in place when you delete it.
      go({ ...place, heading: place.heading ?? listOf(entry, rules.layout) });
      jumpTo(entryElement(entry.id));
    }
    const comment = comments.entries.find((c) => c.id === place.add);
    if (comment) {
      const form = formFromComment(comment, rules.entries);
      desk.begin(ADDING, { doing: "edit", form });
    }
  };
  const ready =
    rules.state === "ready" &&
    (place.add === null || comments.state === "ready");
  useEffect(() => {
    if (ready) arrive.current?.();
  }, [ready]);

  return {
    now,
    rules,
    comments,
    use,
    notRead,
    overruled: stillDisagreeing(
      use.activity?.overruled ?? [],
      comments.entries,
      rules.entries
    ),
    cases: openCases(use.activity?.no_rule ?? [], rules.entries),
    sessionOf,
    waiting: asked.filter((rule) =>
      ["idle", "not_started"].includes(sessionOf(rule).state)
    ),
    requestsUnknown: asked.some((rule) => sessionOf(rule).state === "failed"),
    since,
    changes,
    place,
    go,
    open,
    query,
    search,
    desk,
    goOn: (id) => {
      const entry = find(id);
      if (entry) open(entry);
      else
        go(id === ADDING ? { heading: place.heading, add: NEW } : { rule: id });
    },
    refresh: async () => {
      await Promise.all([reread(), use.refresh()]);
    },
  };
}
