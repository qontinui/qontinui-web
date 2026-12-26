"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { COMPANY } from "../company";
import { CONTACT_EMAIL, contactMailto } from "../contact";
import { WhatHappens } from "../start/what-happens";
import { SignupForm, type SentProposal } from "./signup-form";

/**
 * The sign-up page's content: the form on the left, what happens next on the right. Once the proposal
 * is sent the confirmation takes the form's place and the right side stays, one step further.
 */

function Sent({ reference, email, proposal }: SentProposal) {
  return (
    <div className="ql-sheet ql-sent" data-ui-bridge-id="signup-sent">
      <p>
        Our reply goes to <b>{email}</b>, with your invitation, the timeline and
        the cost estimate. No automatic email comes first, so keep this
        reference:
      </p>
      <p className="ql-reference">{reference}</p>
      <p>
        To add something or send documents, write to{" "}
        <a href={contactMailto(`Proposal ${reference}`)}>{CONTACT_EMAIL}</a> and
        quote it.
      </p>
      <h2 id="ql-sent-title">What you sent</h2>
      {/* A long one scrolls in its box, which the keyboard has to be able to reach. */}
      <div
        className="ql-sent-text"
        role="region"
        aria-labelledby="ql-sent-title"
        tabIndex={0}
      >
        <blockquote>{proposal}</blockquote>
      </div>
      <div className="ql-actions">
        <Link className="ql-btn ql-btn-primary" href="/work">
          See what the factory built
        </Link>
        <Link className="ql-btn ql-btn-plain" href="/#film">
          Watch an example project
        </Link>
      </div>
    </div>
  );
}

export function Signup() {
  const [sent, setSent] = useState<SentProposal | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (sent) titleRef.current?.focus();
  }, [sent]);

  return (
    <>
      <h1
        id="signup-title"
        ref={titleRef}
        tabIndex={-1}
        data-ui-bridge-id="signup-title"
      >
        {sent
          ? "Your proposal is with us."
          : "Sign up with your first project."}
      </h1>
      {sent ? null : (
        <p className="ql-signup-lead">
          You get a plan, a timeline and a cost estimate. No payment now.
        </p>
      )}
      <div className="ql-signup-grid">
        {sent ? <Sent {...sent} /> : <SignupForm onSent={setSent} />}
        <aside className="ql-signup-next" aria-labelledby="ql-next-title">
          <h2 id="ql-next-title">What happens next</h2>
          <WhatHappens sent={sent !== null} />
          <h2>Who you are writing to</h2>
          <address data-ui-bridge-id="signup-company">
            {COMPANY.name}
            <br />
            {COMPANY.street}, {COMPANY.postcode} {COMPANY.city},{" "}
            {COMPANY.country}
            <br />
            <a href={contactMailto("Qontinui")}>{CONTACT_EMAIL}</a>
          </address>
        </aside>
      </div>
    </>
  );
}
