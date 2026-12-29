"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  SETTINGS_ITEMS,
  isItemAvailable,
  type NavigationItem,
} from "@qontinui/navigation";
import { resolveIcon } from "@/components/navigation/sidebar/icon-resolver";

/**
 * Locally-defined extra settings entries that haven't been added to the
 * shared ``qontinui-navigation`` package yet. The co-pilot entry is
 * §4.5 of the production-safe UI Bridge plan; we surface it here
 * directly rather than gating on a navigation-package release.
 */
const LOCAL_EXTRA_SETTINGS: NavigationItem[] = [
  {
    id: "settings-co-pilot",
    label: "AI Co-Pilot",
    icon: "Bot",
    description: "Opt in to the AI co-pilot and view activity audit log",
    route: "/settings/co-pilot",
    color: "#FFD700",
  },
  {
    id: "settings-notifications",
    label: "Notifications",
    icon: "Bell",
    description:
      "Per-type notification delivery preferences (in-app and email)",
    route: "/settings/notifications",
    color: "#FFD700",
    platforms: ["web"],
  },
  {
    id: "settings-fleet",
    label: "Fleet",
    icon: "Server",
    description: "Test-host designation and auto-fresh deployment management",
    route: "/settings/fleet",
    color: "#FFD700",
    platforms: ["web"],
  },
  {
    id: "settings-agents",
    label: "Agents",
    icon: "Bot",
    description:
      "Per-user agent registry preferences (enable/disable + spawn disposition)",
    route: "/settings/agents",
    color: "#FFD700",
    platforms: ["web"],
  },
  // NOTE: `settings-agent-commands` used to sit here. The corpus it edited
  // gained a fleet-default layer that an account-scoped settings page cannot
  // express, so the editor moved to `/admin/coord/agent-commands` (plan
  // `2026-08-20-fleet-served-agent-skills.md`, Phase 3) and the old route is a
  // permanent redirect in `next.config.mjs`. Do not re-add an entry here: a
  // second editor over one corpus is what the move exists to prevent.
];

function getSettingsNavItems(): {
  id: string;
  label: string;
  icon: React.ReactNode;
  href: string;
  description: string;
}[] {
  return [...SETTINGS_ITEMS, ...LOCAL_EXTRA_SETTINGS]
    .filter((item) => isItemAvailable(item, "web"))
    .map((item: NavigationItem) => ({
      id: item.id,
      label: item.label,
      icon: resolveIcon(item.icon, "size-4"),
      href: item.route ?? `/settings/${item.id.replace("settings-", "")}`,
      description: item.description ?? "",
    }));
}

export default function SettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();

  const visibleItems = getSettingsNavItems();

  // On a phone the strip is wider than the screen: bring the open page's entry
  // into view, so it does not look as if no entry were selected.
  const activeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [pathname]);

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Settings Sidebar — a strip above the content on a phone, where a
          fixed column would leave the settings themselves about 100px. */}
      <nav className="w-full shrink-0 overflow-x-auto border-b border-border bg-background md:w-56 md:overflow-y-auto md:border-b-0 md:border-r">
        <div className="p-2 md:p-3">
          <h2 className="hidden md:block px-3 py-2 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
            Settings
          </h2>
          <div className="flex gap-1 md:block md:space-y-0.5">
            {visibleItems.map((item) => {
              const isActive =
                pathname === item.href || pathname?.startsWith(item.href + "/");
              return (
                <button
                  key={item.id}
                  ref={isActive ? activeRef : undefined}
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => router.push(item.href)}
                  className={cn(
                    "shrink-0 md:w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors",
                    isActive
                      ? "bg-primary/10 text-primary font-medium"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted"
                  )}
                >
                  <span className="shrink-0">{item.icon}</span>
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </nav>

      {/* Settings Content */}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}
