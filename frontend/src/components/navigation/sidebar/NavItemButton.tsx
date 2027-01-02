"use client";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useNavigationItem } from "@qontinui/navigation";
import type { NavItem } from "./types";
import { NAVIGATION_ONLY_PROPS } from "@/components/console/navigationOnly";

export interface NavItemButtonProps {
  item: NavItem;
  isCollapsed: boolean;
  isActive?: boolean;
  onClick?: () => void;
  mounted?: boolean;
}

export function NavItemButton({
  item,
  isCollapsed,
  isActive,
  onClick,
  mounted,
}: NavItemButtonProps) {
  // Register this nav entry with the UI Bridge so agent-driven discovery
  // can see every leaf item as `nav:<item.id>`. The hook is a no-op when
  // `@qontinui/ui-bridge` isn't wired up (e.g. during SSR hydration in a
  // test env), so it's safe to call unconditionally.
  useNavigationItem(item, onClick ?? (() => {}));

  // A nav entry only navigates: it stays live in presentation mode (plan
  // 2026-10-23-console-presentation-spaces D3.2).
  const content = (
    <button
      {...NAVIGATION_ONLY_PROPS}
      onClick={onClick}
      aria-current={isActive ? "page" : undefined}
      data-nav-id={item.id}
      data-tutorial-id={`nav-${item.id}`}
      data-route={item.route}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors",
        isActive
          ? "bg-surface-hover font-medium text-text-primary"
          : "text-text-muted hover:bg-surface-hover hover:text-text-primary",
        isCollapsed && "justify-center"
      )}
    >
      <span style={{ color: isActive ? item.color : undefined }}>
        {item.icon}
      </span>
      {!isCollapsed && (
        <>
          <span className="flex-1 text-left">{item.label}</span>
          {mounted && item.hiddenInProd && (
            <Badge
              variant="outline"
              className="ml-auto h-5 px-1.5 text-[10px] font-medium border-gray-500/30 bg-gray-500/10 text-gray-400"
            >
              dev
            </Badge>
          )}
          {item.badge && (
            <Badge
              variant="outline"
              className={cn(
                "ml-auto h-5 px-1.5 text-[10px] font-medium",
                item.badge === "beta" &&
                  "border-amber-500/30 bg-amber-500/10 text-amber-400",
                item.badge === "experimental" &&
                  "border-purple-500/30 bg-purple-500/10 text-purple-400"
              )}
            >
              {item.badge}
            </Badge>
          )}
        </>
      )}
    </button>
  );

  if (isCollapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{content}</TooltipTrigger>
        <TooltipContent side="right" className="flex items-center gap-2">
          {item.label}
          {item.badge && (
            <Badge variant="outline" className="h-4 px-1 text-[10px]">
              {item.badge}
            </Badge>
          )}
        </TooltipContent>
      </Tooltip>
    );
  }

  return content;
}
