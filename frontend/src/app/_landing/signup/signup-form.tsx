"use client";

import { CircleAlert } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { CONTACT_EMAIL, contactMailto } from "../contact";
import {
  PROPOSAL_FIELDS,
  clearDraft,
  restoreDraft,
  saveDraft,
  type ProposalField,
} from "../start/draft";
import { useReady } from "../use-ready";
import {
  check,
  sendProposal,
  type FieldErrors,
  type ProposalForm,
} from "./send-proposal";

/**
 * Signing up: the first project proposal and who sends it, on one sheet. What was typed on the
 * landing page is already here, and what is typed here survives a reload (`start/draft.ts`).
 *
 * The form asks for no password and no card. An account is opened by a person for now (self-service
 * registration is switched off), and the form says so before anything is sent.
 *
 * The browser must never submit this form by itself: that would put the proposal and the email
 * address into the page's address. So the button is off in the HTML the server sends and comes on
 * with the script. The fields belong to the browser, not to React's state, so what someone types
 * before that moment is kept.
 */

export interface SentProposal {
  reference: string;
  email: string;
  proposal: string;
}
/** The trap for programs, sent as `website`. Under that name a password manager would fill it in for a person. */
const TRAP = "more";
const Address = () => (
  <a href={contactMailto("A project for Qontinui")}>{CONTACT_EMAIL}</a>
);

function valuesOf(form: HTMLFormElement): ProposalForm {
  const data = new FormData(form);
  const text = (name: ProposalField | typeof TRAP) =>
    String(data.get(name) ?? "");
  return {
    proposal: text("proposal"),
    name: text("name"),
    email: text("email"),
    company: text("company"),
    website: text(TRAP),
  };
}

function Field({
  name,
  label,
  error,
  children,
}: {
  name: ProposalField;
  label: ReactNode;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="ql-field" data-invalid={error ? "" : undefined}>
      <label htmlFor={`signup-${name}`}>{label}</label>
      {children}
      {error ? (
        <p
          className="ql-field-error"
          id={`signup-${name}-error`}
          data-ui-bridge-id={`signup-${name}-error`}
        >
          <CircleAlert aria-hidden="true" /> {error}
        </p>
      ) : null}
    </div>
  );
}

export function SignupForm({
  onSent,
}: {
  onSent: (sent: SentProposal) => void;
}) {
  const ready = useReady();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<"too-many" | "failed" | null>(null);
  const [sending, setSending] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const problemRef = useRef<HTMLDivElement>(null);
  const submission = useRef<{ words: string; id?: string }>(null);

  const fieldOf = (name: ProposalField) =>
    formRef.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `#signup-${name}`
    );

  useEffect(() => {
    for (const name of PROPOSAL_FIELDS) {
      const field = fieldOf(name);
      if (field) restoreDraft(name, field);
    }
  }, []);
  useEffect(() => {
    if (problem) problemRef.current?.scrollIntoView({ block: "nearest" });
  }, [problem]);

  const changed = (name: ProposalField, value: string) => {
    saveDraft(name, value);
    setErrors((now) => (now[name] ? { ...now, [name]: undefined } : now));
  };
  const showErrors = (found: FieldErrors) => {
    setErrors(found);
    const first = PROPOSAL_FIELDS.find((name) => found[name]);
    if (first) fieldOf(first)?.focus();
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending) return;
    const form = valuesOf(event.currentTarget);
    setProblem(null);
    const found = check(form);
    if (Object.keys(found).length > 0) {
      showErrors(found);
      return;
    }
    setErrors({});
    setSending(true);
    // The same words again are the same submission, in case only the answer got lost. Changed words are a new one.
    const words = JSON.stringify(form);
    if (submission.current?.words !== words)
      submission.current = { words, id: crypto.randomUUID?.() };
    const result = await sendProposal(form, submission.current.id);
    setSending(false);
    if (result.kind === "sent") {
      clearDraft();
      onSent({
        reference: result.reference,
        email: form.email.trim(),
        proposal: form.proposal.trim(),
      });
    } else if (result.kind === "refused") {
      showErrors(result.errors);
    } else {
      setProblem(result.kind);
    }
  };
  const field = (name: ProposalField) => ({
    id: `signup-${name}`,
    name,
    className: "ql-input",
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `signup-${name}-error` : undefined,
    onChange: (event: { target: { value: string } }) =>
      changed(name, event.target.value),
    "data-ui-bridge-id": `signup-${name}`,
  });

  return (
    <form
      className="ql-sheet"
      ref={formRef}
      onSubmit={submit}
      noValidate
      aria-label="Sign up"
    >
      <Field
        name="proposal"
        label="What do you want to build?"
        error={errors.proposal}
      >
        <textarea
          rows={6}
          required
          placeholder="What it is for, who will use it, what it has to do."
          {...field("proposal")}
          className="ql-input ql-input-big"
        />
      </Field>
      <div className="ql-field-row">
        <Field name="name" label="Your name" error={errors.name}>
          <input
            type="text"
            autoComplete="name"
            maxLength={120}
            required
            {...field("name")}
          />
        </Field>
        <Field name="email" label="Email" error={errors.email}>
          <input
            type="email"
            autoComplete="email"
            maxLength={254}
            required
            {...field("email")}
          />
        </Field>
        <Field
          name="company"
          label={
            <>
              Company <span>optional</span>
            </>
          }
          error={errors.company}
        >
          <input
            type="text"
            autoComplete="organization"
            maxLength={160}
            {...field("company")}
          />
        </Field>
      </div>
      <div className="ql-visually-hidden" aria-hidden="true">
        <label htmlFor="signup-more">Leave this empty</label>
        <input
          id="signup-more"
          name={TRAP}
          type="text"
          tabIndex={-1}
          autoComplete="off"
        />
      </div>
      <div className="ql-signup-alert" role="alert" ref={problemRef}>
        {problem ? (
          <p className="ql-signup-problem">
            <CircleAlert aria-hidden="true" />
            <span>
              {problem === "too-many"
                ? "Several proposals have already come from your network in the last hour, so this one was not sent. Please try again in an hour, or write to "
                : "We could not confirm that your proposal arrived. Your text is still here. Please try again, or write to "}
              <Address />.
            </span>
          </p>
        ) : null}
      </div>
      <div className="ql-signup-send">
        <button
          type="submit"
          className="ql-btn ql-btn-primary"
          disabled={!ready}
          aria-disabled={sending || undefined}
          data-ui-bridge-id="signup-send"
        >
          {sending ? "Sending" : "Send proposal"}
        </button>
        <p>
          We open accounts by invitation, and yours comes with our answer. We
          use what you send to prepare that answer and to open your account:{" "}
          <Link href="/privacy#proposals">how we handle it</Link>. Qontinui is
          for businesses only, under our{" "}
          <Link href="/terms">Terms of Service</Link>.
        </p>
      </div>
      <noscript>
        <p className="ql-signup-problem">
          This form needs JavaScript. You can also write to <Address />.
        </p>
      </noscript>
    </form>
  );
}
