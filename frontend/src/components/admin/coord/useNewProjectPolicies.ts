"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchPolicySource } from "@/lib/api/operations/tenants";
import {
  readNewProjectPolicies,
  saveNewProjectPolicies,
} from "@/lib/api/newProjectPoliciesPreference";
import type { NewProjectPolicies } from "@/components/sessions/types";

export interface NewProjectPoliciesChoice {
  /** Coord says this person may start a project with the owner's policies. */
  offered: boolean;
  /** Not known yet whether there is a choice; creating waits for it. */
  loading: boolean;
  /** Nobody could say whether there is a choice. */
  unread: boolean;
  sourceName: string;
  count: number;
  /** The switch: the current policies (on), or the published edition. */
  current: boolean;
  setCurrent: (on: boolean) => void;
  /** The switch is not where this person's default puts it. */
  differsFromDefault: boolean;
  remember: boolean;
  setRemember: (on: boolean) => void;
  /** What to send; `undefined` when nothing was offered. */
  policies: NewProjectPolicies | undefined;
  /**
   * Save the switch as the default when that was asked for. `false`: it was
   * asked for and not saved.
   */
  saveDefault: () => Promise<boolean>;
}

interface Offer {
  sourceName: string;
  count: number;
  /**
   * This person's default: on, unless they turned it off for good. Off too
   * when that could not be read, because off is what gives nothing away.
   */
  defaultOn: boolean;
}

/** The New project dialog's policy choice, read each time it opens. */
export function useNewProjectPolicies(open: boolean): NewProjectPoliciesChoice {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [loading, setLoading] = useState(open);
  const [unread, setUnread] = useState(false);
  const [current, setCurrent] = useState(true);
  const [remember, setRemember] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setOffer(null);
    setLoading(true);
    setUnread(false);
    setRemember(false);
    void Promise.all([fetchPolicySource(), readNewProjectPolicies()]).then(
      ([source, saved]) => {
        if (!live) return;
        setLoading(false);
        setUnread(source === null);
        if (!source?.eligible) return;
        const defaultOn = saved === "current" || saved === null;
        setOffer({
          sourceName: source.source_name ?? "your main project",
          count: source.policy_count ?? 0,
          defaultOn,
        });
        setCurrent(defaultOn);
      }
    );
    return () => {
      live = false;
    };
  }, [open]);

  const policies: NewProjectPolicies | undefined =
    offer === null ? undefined : current ? "current" : "published";
  const differsFromDefault = offer !== null && current !== offer.defaultOn;

  const saveDefault = useCallback(
    async () =>
      policies === undefined || !differsFromDefault || !remember
        ? true
        : saveNewProjectPolicies(policies),
    [policies, differsFromDefault, remember]
  );

  return {
    offered: offer !== null,
    loading,
    unread,
    sourceName: offer?.sourceName ?? "",
    count: offer?.count ?? 0,
    current,
    setCurrent,
    differsFromDefault,
    remember,
    setRemember,
    policies,
    saveDefault,
  };
}
