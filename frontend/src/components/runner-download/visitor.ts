"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { useMediaQuery } from "@/hooks/use-media-query";
import type { RunnerPlatform } from "@/lib/runner-release";

export interface Visitor {
  /** Null when the browser does not say, and while rendering on the server. */
  platform: RunnerPlatform | null;
  /** On a phone, or in a window as narrow as one. */
  phone: boolean;
  /** Only the window is that narrow. */
  narrowWindow: boolean;
}

export function platformOf(userAgent: string): RunnerPlatform | null {
  if (/windows/i.test(userAgent)) return "windows";
  if (/mac/i.test(userAgent)) return "macos";
  if (/linux|x11/i.test(userAgent)) return "linux";
  return null;
}

/** Phones name a desktop system too: an iPhone says Mac, an Android Linux. */
export function isPhone(userAgent: string): boolean {
  return /android|iphone|ipod|ipad|mobile/i.test(userAgent);
}

const never = () => () => {};

export function useVisitor(): Visitor {
  const userAgent = useSyncExternalStore(
    never,
    () => window.navigator.userAgent,
    () => ""
  );
  const narrow = useMediaQuery("(max-width: 639px)");
  const onPhone = isPhone(userAgent);
  return {
    platform: platformOf(userAgent),
    phone: narrow || onPhone,
    narrowWindow: narrow && !onPhone,
  };
}

/**
 * The `refused` reason a declined download came back with, until it is cleared.
 * It leaves the address at once, so a reload or a shared link does not repeat it.
 */
export function useRefusedReason(): [string | null, () => void] {
  const [reason, setReason] = useState<string | null>(null);

  useEffect(() => {
    const address = new URL(window.location.href);
    const refused = address.searchParams.get("refused");
    if (refused === null) return;
    setReason(refused);
    address.searchParams.delete("refused");
    window.history.replaceState(window.history.state, "", address);
  }, []);

  const clear = useCallback(() => setReason(null), []);
  return [reason, clear];
}
