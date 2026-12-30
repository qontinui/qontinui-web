import { Check } from "lucide-react";

import "./what-happens.css";

/**
 * What a proposal leads to, in order. On the landing page and beside the sign-up form, where the
 * first step is ticked once the proposal was sent.
 */
export function WhatHappens({ sent = false }: { sent?: boolean }) {
  return (
    <ol className="ql-happens">
      <li data-done={sent ? "" : undefined}>
        {sent ? <Check aria-hidden="true" /> : null}
        <h3>{sent ? "You sent your proposal" : "You send your proposal"}</h3>
        <p>
          {sent ? "" : "A few sentences are enough. "}You can send documents
          later, by email. If they contain personal data, we sign a data
          processing agreement first.
        </p>
      </li>
      <li>
        <h3>You get a timeline and a cost estimate</h3>
        <p>
          By email, with the plan Qontinui would follow, before you pay
          anything. We can&apos;t name a date for the reply yet.
        </p>
      </li>
      <li>
        <h3>You add a card, and the work begins</h3>
        <p>Until then nothing is built and nothing is charged.</p>
      </li>
    </ol>
  );
}
