"use client";

import { useState } from "react";

import { AuthDialog } from "@/components/auth-dialog";

/**
 * "Sign in" in the landing header. It opens the same AuthDialog the previous landing page and the
 * marketing header open, so an existing user signs in from `/` exactly as before (and the e2e
 * login flows that start at `/` keep working).
 */
export function SignInButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ql-nav-button" type="button" data-ui-bridge-id="landing-sign-in" onClick={() => setOpen(true)}>
        Sign in
      </button>
      <AuthDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
