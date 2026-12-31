"use client";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ReactNode } from "react";
import { useGuardedRouter } from "@/hooks/use-leave-guard";

/** Every page and menu below asks before it leaves unsaved work, also when it
 *  navigates by `useRouter`. */
export function GuardedNavigation({ children }: { children: ReactNode }) {
  return (
    <AppRouterContext.Provider value={useGuardedRouter()}>
      {children}
    </AppRouterContext.Provider>
  );
}
