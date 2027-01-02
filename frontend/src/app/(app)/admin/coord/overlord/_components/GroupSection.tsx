import type { ActivityPage } from "../_hooks/useActivityPage";
import type { LineGroup } from "../_lib/activityLines";
import { LIST_HEADINGS, listElement } from "../_lib/lists";
import { unmovedWords } from "../_lib/listWords";
import { LineList } from "./LineList";

/** One list of sessions, under its heading. */
export function GroupSection({
  group,
  atLeast,
  page,
}: {
  group: LineGroup;
  /** "at least " while a part of the window could not be read. */
  atLeast: string;
  page: ActivityPage;
}) {
  const { list, lines, count } = group;
  const unmoved = unmovedWords(group);
  const id = listElement(list);
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      className="scroll-mt-4 space-y-1.5"
      data-testid={`overlord-activity-group-${list}`}
    >
      <h2 id={`${id}-heading`} className="text-sm font-semibold">
        {LIST_HEADINGS[list]}{" "}
        <span className="font-normal text-muted-foreground tabular-nums">
          {atLeast}
          {count.toLocaleString("en-GB")}
          {unmoved && `, ${unmoved}`}
        </span>
      </h2>
      <LineList list={list} lines={lines} page={page} />
    </section>
  );
}
