"use client";

import { useEffect, useRef } from "react";

import { CONTACT_EMAIL, contactMailto } from "../contact";
import { useReady } from "../use-ready";
import { readDraft, restoreDraft, saveDraft } from "./draft";

/**
 * The page ends where the film began, now with the visitor's own words. What is written here is kept
 * in this browser letter by letter and stands in the sign-up form on the next page, whichever link leads
 * there. The field has no `name`, so the form's own submission carries nothing in the address, and the
 * browser is asked not to fill it in: after "Back" it would put an older text over the one written since.
 */
export function StartPrompt() {
  const ready = useReady();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    restoreDraft("proposal", field);
    // Some browsers bring the page back exactly as it was left; the text may have grown since, or been sent.
    const back = (event: PageTransitionEvent) => {
      if (event.persisted) field.value = readDraft("proposal");
    };
    window.addEventListener("pageshow", back);
    return () => window.removeEventListener("pageshow", back);
  }, []);
  return (
    <form className="ql-sheet ql-start-sheet" action="/signup">
      <h2 id="ql-start-title">
        <label htmlFor="ql-start-text">What do you want to build?</label>
      </h2>
      <textarea
        className="ql-input ql-input-big"
        id="ql-start-text"
        ref={fieldRef}
        rows={4}
        autoComplete="off"
        placeholder="What it is for, who will use it, what it has to do."
        onChange={(event) => saveDraft("proposal", event.currentTarget.value)}
        data-ui-bridge-id="landing-start-text"
      />
      <div className="ql-start-foot">
        <button
          type="submit"
          className="ql-btn ql-btn-primary"
          disabled={!ready}
          data-ui-bridge-id="landing-start-continue"
        >
          Continue
        </button>
        <p>
          Nothing is sent yet. Prefer email?{" "}
          <a href={contactMailto("A project for Qontinui")}>{CONTACT_EMAIL}</a>
        </p>
      </div>
      <noscript>
        <p>
          “Continue” needs JavaScript. An email to the address above works
          without it.
        </p>
      </noscript>
    </form>
  );
}
