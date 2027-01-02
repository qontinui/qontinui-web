"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import type { RequestSession } from "../../_rules/_hooks/useRequestSessions";
import { dateInWords } from "../../_rules/_lib/dates";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { ActionButton } from "../../_shared/ActionButton";
import { LINK, SESSIONS_PAGE } from "../../_shared/links";
import type { RulesPage } from "../_hooks/useRulesPage";

const STANDS: Record<RequestSession["state"], ReactNode> = {
  idle: (
    <>
      No session has taken it yet. One may have started all the same: look at{" "}
      <Link href={SESSIONS_PAGE} className={LINK}>
        the sessions
      </Link>{" "}
      before you try again.
    </>
  ),
  loading: "A session took it.",
  starting: "A session is starting for it.",
  not_started: "No session started for it.",
  gone: "A session took it. Where that session stands is no longer on record.",
  ready:
    "A session took it. It changes the program first and this rule after it.",
  failed: "A session took it. Where that session stands could not be read.",
};

/**
 * The change you asked for, and the session that makes it. Only where you can
 * change the rule is there a button to ask again, or to take the request back.
 */
export function RequestNote({
  rule,
  page: { now, desk, sessionOf },
  changeable = false,
}: {
  rule: Entry;
  page: RulesPage;
  changeable?: boolean;
}) {
  const { request } = rule;
  if (request === null) return null;
  const { state, ...session } = sessionOf(rule);
  const started = state !== "not_started";
  const href = started ? session.href : null;
  const on = dateInWords(request.date, new Date(now));
  const last = desk.outcomeOf(rule.id);
  // Right after you asked, the outcome says what became of it.
  const told = request.session === null && last?.ofRequest;
  const taken = told ? last.done : request.session !== null && started;
  return (
    <section
      className="max-w-prose space-y-2"
      data-testid="overlord-rules-request"
    >
      <p className="break-words">
        You asked for a change on {on}: “{request.text}”
      </p>
      {!told && <p>{desk.asking === rule.id ? "Asking…" : STANDS[state]}</p>}
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {href && (
          <Link
            href={href}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Open session
          </Link>
        )}
        {changeable && (
          <>
            {!taken && (
              <ActionButton
                id="overlord-rules-ask-again"
                label="Try again"
                does="Starts a session for the same request."
                sending="Asking…"
                effect="write"
                disabled={desk.busy}
                onPress={() => desk.ask(rule, request.text, "")}
              />
            )}
            <ActionButton
              id="overlord-rules-withdraw"
              label="Take the request back"
              does="Removes your request from the rule. A session that took it goes on until you stop it."
              effect="write"
              variant="ghost"
              disabled={desk.busy}
              onPress={() => desk.withdraw(rule, href)}
            />
          </>
        )}
      </div>
    </section>
  );
}
