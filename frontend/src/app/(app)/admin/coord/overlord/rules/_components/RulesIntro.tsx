import { CoordAdminOnly } from "@/components/admin/coord/CoordAdminOnly";

/** Who reads the rules, what you can do with them, and what counts more. */
export function RulesIntro() {
  return (
    <p
      className="text-xs text-muted-foreground"
      data-testid="overlord-rules-intro"
    >
      /next-move and the checks of closed sessions read these rules before every
      decision.{" "}
      <CoordAdminOnly>
        Open one to change or delete it; every change can be taken back.{" "}
      </CoordAdminOnly>
      Your comment beats a rule, and a rule beats the command. “The operator”
      and “you” mean this project&apos;s administrators.
    </p>
  );
}
