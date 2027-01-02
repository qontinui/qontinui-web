import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/** Shows that a row opens when it is pressed, and whether it is open. */
export function OpensMark({ open }: { open: boolean }) {
  return (
    <ChevronRight
      aria-hidden
      className={cn(
        "size-3.5 shrink-0 text-muted-foreground transition-transform",
        open && "rotate-90"
      )}
    />
  );
}
