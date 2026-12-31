"use client";

import { useRef } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AuthForm } from "@/components/auth-form";

interface AuthDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AuthDialog({ open, onOpenChange }: AuthDialogProps) {
  // Sign-in is a full-page redirect to the Cognito hosted UI, so there is no
  // in-dialog success callback — the `/auth/callback` route establishes the
  // session and lands the user on the post-login home after the round-trip.
  //
  // No `next` is passed on purpose: the destination is owned solely by
  // `/auth/callback` (the Coord Console). Passing one here previously routed
  // through the `/dashboard` shim and landed users on `/build/workflows` — a
  // hidden, advanced-only authoring surface, not the product's home.
  //
  // The dialog is opened by state, so it has no trigger of its own to give the
  // focus back to when it closes: the button that had the focus is remembered.
  const openerRef = useRef<HTMLElement | null>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[100dvh] overflow-y-auto sm:max-w-[425px]"
        onOpenAutoFocus={() => {
          openerRef.current = document.activeElement as HTMLElement | null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          openerRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Sign in</DialogTitle>
          <DialogDescription>
            Sign in to your Qontinui account.
          </DialogDescription>
        </DialogHeader>

        <AuthForm />
      </DialogContent>
    </Dialog>
  );
}
