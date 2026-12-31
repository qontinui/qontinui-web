"use client";

import { useRef, useState } from "react";

import { CONTACT_EMAIL, contactMailto } from "./contact";

/**
 * The contact address, large and selectable, with a copy button and a mailto link. A mailto link
 * does nothing for a visitor with no mail client, so the address itself is always on screen.
 */
export function CopyEmail() {
  const addressRef = useRef<HTMLSpanElement>(null);
  const [status, setStatus] = useState("");

  const selectAddress = () => {
    const node = addressRef.current;
    const selection = window.getSelection();
    if (!node || !selection) return;
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
    setStatus("Address selected. Press Ctrl+C or Cmd+C to copy it.");
  };

  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(CONTACT_EMAIL);
      setStatus(`Copied ${CONTACT_EMAIL}`);
    } catch {
      selectAddress();
    }
  };

  return (
    <>
      <div className="ql-mail">
        <span className="ql-mail-addr" ref={addressRef}>
          {CONTACT_EMAIL}
        </span>
        <span className="ql-mail-actions">
          <button className="ql-btn ql-btn-plain" type="button" onClick={copy}>
            Copy address
          </button>
          <a
            className="ql-btn ql-btn-plain"
            href={contactMailto("A project for Qontinui")}
          >
            Write an email
          </a>
        </span>
      </div>
      <p className="ql-status" role="status" aria-live="polite">
        {status}
      </p>
    </>
  );
}
