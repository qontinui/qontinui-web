import type { ActivityPage } from "../_hooks/useActivityPage";
import { firstQuestion, outcomeAndTime, sessionName } from "../_lib/lineWords";
import type { Line } from "../_lib/lists";
import { OpenedLine } from "./OpenedLine";

/** The opened line beside the list, on a screen that has room for both. */
export function SidePanel({ line, page }: { line: Line; page: ActivityPage }) {
  return (
    <aside
      aria-label="The opened session"
      // The first line opens by itself. It stays open once you press something in it.
      onClickCapture={() => page.choose(line)}
      className="sticky top-4 max-h-[calc(100dvh-8rem)] overflow-y-auto"
    >
      <header className="space-y-1 rounded-t-md border border-border bg-accent/60 px-4 py-2">
        <h2 className="text-sm font-semibold break-words">
          {sessionName(line.session)}
        </h2>
        {!firstQuestion(line)?.text && (
          <p className="text-sm break-words">{line.sentence}</p>
        )}
        <p className="text-xs text-muted-foreground">
          {outcomeAndTime(line, page.now)}
        </p>
      </header>
      <OpenedLine key={line.id} line={line} page={page} />
    </aside>
  );
}
