"use client";

/**
 * One of the Costs page's record tables, editable in place through the kit's
 * `RecordTable`: the one component behind its recurring costs, costs and
 * categories.
 *
 * Every row is its own record, so a change is written as soon as it is made:
 * one create, update or delete per row (`planWrites`), each naming the
 * version it was built on. A write somebody else has overtaken is a conflict
 * shown side by side, never an overwrite: whatever the writer chooses, a field
 * only the other person changed stays as they wrote it (`threeWayMerge`).
 * Controls are absent for a reader who may not edit.
 */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChangeLogPanel } from "@/components/overview/editing/ChangeLogPanel";
import { ConflictDialog } from "@/components/overview/editing/ConflictDialog";
import { RecordTable } from "@/components/overview/editing/RecordTable";
import {
  VersionConflictError,
  describeWriteFailure,
  type VersionedRecord,
  type WriteSource,
} from "@/components/overview/editing/api";
import { cellText } from "@/components/overview/editing/fields";
import { useFocusAfterRender } from "@/components/overview/editing/focus";
import { threeWayMerge } from "@/components/overview/editing/merge";
import { useResourceDescriptor } from "@/components/overview/editing/permissions";
import type { TableDeclaration } from "@/components/overview/editing/registry";
import type {
  SaveResult,
  UpdateOptions,
} from "@/components/overview/editing/useResource";
import { bodyOf, planWrites, type Writes } from "../../_lib/costs";

/** What is said under the table. `rule`: an open row that can't be sent as it
 *  stands, or that the server refused. `send`: any other write that was
 *  refused or lost. */
interface Problems {
  from: "rule" | "send";
  lines: string[];
}
const NO_PROBLEMS: Problems = { from: "send", lines: [] };

interface Audited extends VersionedRecord {
  updated_at: string;
  updated_by: string | null;
}

/** An update somebody else overtook. `base` is the row mine was built on, so
 *  a choice can tell what I changed from what they did. */
interface Overtaken<Rec, Row> {
  kind: "update";
  base: Row;
  mine: Row;
  theirs: Rec;
}

/** A row typed here that was refused or lost, to put right and send again. */
interface Refused<Row> {
  row: Row;
  /** A create that got no clear answer: its key, and the row as sent each
   *  time, any of which may be what is stored. */
  lost?: { key: string; sent: Row[] };
}

type Pending<Rec, Row> = Overtaken<Rec, Row> | { kind: "delete"; theirs: Rec };

export interface RecordSectionProps<
  Rec extends Audited,
  Row extends { id: string },
> {
  /** Registry name, for the permission, schema and change log. */
  resource: string;
  table: TableDeclaration<Row>;
  records: Rec[];
  toRow: (record: Rec) => Row;
  /** The fields a write may carry. */
  writable: readonly string[];
  /** How a pasted row finds the one it updates; without it a paste adds. */
  matchKey?: (row: Row) => string;
  /** A rule the served schema cannot express, refused before sending. */
  rowProblem?: (row: Row) => string | null;
  /** A row (a create) or a patch (an update) as the API takes it, or the
   *  sentence saying why it cannot be sent. */
  toBody: (
    fields: Partial<Row>,
    mode: "create" | "update"
  ) => Record<string, unknown> | string;
  /** Names the row in a message. */
  label: (row: Row) => string;
  /** The record as text, for the conflict dialog. */
  describe: (row: Row) => string;
  canEdit: boolean;
  /** Which rows this viewer may change; omitted, all of them. */
  rowEditable?: (row: Row) => boolean;
  create: (
    body: Record<string, unknown>,
    options?: { source?: WriteSource; key?: string }
  ) => Promise<SaveResult<Rec>>;
  update: (
    current: Rec,
    patch: Record<string, unknown>,
    options?: UpdateOptions<Rec>
  ) => Promise<SaveResult<Rec>>;
  remove: (id: string, version: number) => Promise<void>;
  drop: (id: string) => void;
  replace: (item: Rec) => void;
  /** Told whether something here would be lost if this went away: an open
   *  editor, a write under way, a conflict to settle. */
  onActiveChange?: (active: boolean) => void;
  /** Called after any write landed, so derived figures can be re-read. */
  onWritten: () => void;
  uiBridgeId: string;
  /**
   * The order records are shown in before the reader sorts a column. Given the
   * records and the batches added in this view (most recent first), so a new
   * record can be kept where the reader will see it. Omit to keep the order
   * the records arrived in.
   */
  arrange?: (records: Rec[], pinned: readonly string[][]) => Rec[];
  /** Open the add row at the top of the table, under the add buttons. */
  newRowFirst?: boolean;
}

export function RecordSection<Rec extends Audited, Row extends { id: string }>({
  resource,
  table,
  records,
  toRow,
  writable,
  matchKey,
  rowProblem,
  toBody,
  label,
  describe,
  canEdit,
  rowEditable,
  create,
  update,
  remove,
  drop,
  replace,
  onActiveChange,
  onWritten,
  uiBridgeId,
  arrange,
  newRowFirst,
}: RecordSectionProps<Rec, Row>) {
  const descriptor = useResourceDescriptor(resource);
  // Records added in this view, one batch per add or paste, newest first.
  const [pinned, setPinned] = useState<string[][]>([]);
  // The conflict being combined: its row is open in the table's editor.
  const [combining, setCombining] = useState<Overtaken<Rec, Row> | null>(null);
  // For its editor to open again.
  const [refused, setRefused] = useState<Refused<Row> | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const combiningNote = useRef<HTMLDivElement>(null);
  const combiningId = useId();
  const focusAfterRender = useFocusAfterRender();
  // Their change can take the row out of `records` (the page's category
  // filter); it stays in the table while it is being combined.
  const held = useMemo(
    () =>
      combining && !records.some((r) => r.id === combining.theirs.id)
        ? [...records, combining.theirs]
        : records,
    [combining, records]
  );
  const arranged = useMemo(
    () => (arrange ? arrange(held, pinned) : held),
    [arrange, held, pinned]
  );
  const rows = useMemo(() => arranged.map(toRow), [arranged, toRow]);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<Problems>(NO_PROBLEMS);
  const setFailures = (lines: string[]) => setProblems({ from: "send", lines });
  // Every overtaken write of one save, shown one at a time so none is lost.
  const [conflicts, setConflicts] = useState<Pending<Rec, Row>[]>([]);
  // One at a time, and not while a row is being combined or written: settling
  // it would replace the rows under the open editor.
  const pending = busy || combining ? null : (conflicts[0] ?? null);
  const addConflict = (c: Pending<Rec, Row>) =>
    setConflicts((all) => [...all, c]);
  const settle = () => setConflicts((all) => all.slice(1));

  /** Whether `field` is stored as it was sent: a decimal "2" comes back "2.00". */
  const storedAsSent = (field: keyof Row, was: Row, stored: Row): boolean =>
    was[field] === stored[field] ||
    (was[field] !== "" &&
      table.fields.some((f) => f.field === field && f.kind === "decimal") &&
      Number(was[field]) === Number(stored[field]));

  const recordOf = (id: string) => held.find((r) => r.id === id);

  /** My change on top of their version. */
  const rebase = useCallback(
    (base: Row, mine: Row, theirs: Row) =>
      threeWayMerge(
        base,
        mine,
        theirs,
        writable as readonly (keyof Row)[],
        table.fields.flatMap((f) =>
          f.kind === "money" ? [[f.field, f.currencyField]] : []
        )
      ),
    [writable, table]
  );

  // Rebuilt when the rows change, so it always sits on the version shown.
  const combined = useMemo(() => {
    if (!combining) return null;
    const at = rows.findIndex((r) => r.id === combining.theirs.id);
    const theirs = rows[at];
    if (!theirs) return null;
    const { merged, both } = rebase(combining.base, combining.mine, theirs);
    return { at, row: merged, theirs, both };
    // `rebase` moves with the declared table (a renamed category), which must
    // not reopen the editor over what has been typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [combining, rows]);
  // A row being added has no place among `rows`, so their changing must not
  // reopen it over what has been typed since.
  const placed = refused?.row.id ? rows : null;
  const reopened = useMemo(() => {
    if (!refused) return null;
    if (!placed) return { at: "new" as const, row: refused.row };
    const at = placed.findIndex((r) => r.id === refused.row.id);
    return at < 0 ? null : { at, row: refused.row };
  }, [refused, placed]);
  // Stable, so the table calls it only when its editor opens or closes —
  // closing it (Done or Cancel) ends the combine, and what was wrong with the
  // row that was open goes with it. What a write answered comes later, and
  // stays said.
  const editorChanged = useCallback((open: boolean) => {
    setEditorOpen(open);
    if (open) return;
    setCombining(null);
    setRefused(null);
    setProblems((was) => (was.from === "rule" ? NO_PROBLEMS : was));
  }, []);

  const active = editorOpen || busy || conflicts.length > 0;
  useEffect(() => onActiveChange?.(active), [active, onActiveChange]);
  useEffect(() => () => onActiveChange?.(false), [onActiveChange]);

  const removeRecord = async (record: Rec): Promise<string | null> => {
    try {
      await remove(record.id, record.version);
      drop(record.id);
      return null;
    } catch (err) {
      if (err instanceof VersionConflictError) {
        const theirs = err.current as Rec;
        replace(theirs);
        addConflict({ kind: "delete", theirs });
        return null;
      }
      return `${label(toRow(record))}: ${describeWriteFailure(err)}`;
    }
  };

  /** `false` when a row breaks a rule: nothing is sent, and an open editor
   *  (a combined row's too) stays open with what was typed. */
  const apply = (next: Row[], how: "edit" | "import"): boolean => {
    const plan = planWrites(rows, next, how, writable, matchKey);
    const broken: string[] = [];
    for (const { row, body } of [
      ...plan.creates.map((row) => ({
        row,
        body: () => toBody(bodyOf(row, writable) as Partial<Row>, "create"),
      })),
      ...plan.updates.map((u) => ({
        row: { ...u.row, ...u.patch },
        body: () => toBody(u.patch, "update"),
      })),
    ]) {
      const problem = rowProblem?.(row) ?? null;
      if (problem) broken.push(`${label(row)}: ${problem}`);
      else if (how === "edit") {
        // A paste sends what it can and names the rest.
        const unsendable = body();
        if (typeof unsendable === "string")
          broken.push(`${label(row)}: ${unsendable}`);
      }
    }
    if (broken.length > 0) {
      setProblems({ from: "rule", lines: broken });
      return false;
    }
    setCombining(null);
    setRefused(null);
    // Only the row given back is the lost one; pasted rows are new.
    if (how === "import") void send(plan, "import");
    else void send(plan, "ui", refused?.lost);
    return true;
  };

  const send = async (
    plan: Writes<Row>,
    source: WriteSource,
    lost?: Refused<Row>["lost"]
  ) => {
    setBusy(true);
    const failures: string[] = [];
    let wrote = false;
    const created: string[] = [];
    let typed: Refused<Row> | null = null;
    const updates: { record: Rec; row: Row; patch: Partial<Row> }[] = [];
    for (const row of plan.creates) {
      const body = toBody(bodyOf(row, writable) as Partial<Row>, "create");
      if (typeof body === "string") {
        failures.push(`${label(row)}: ${body}`);
        continue;
      }
      const result = await create(body, {
        source,
        ...(lost ? { key: lost.key } : {}),
      });
      if (result.ok) {
        wrote = true;
        created.push(result.item.id);
        // The answer may be what an earlier send made, without what has been
        // changed since. A field emptied since is the server's to fill in,
        // unless it still holds what was sent before.
        const stored = toRow(result.item);
        const edited = (writable as readonly (keyof Row)[]).filter(
          (f) =>
            lost?.sent.some((was) => was[f] !== row[f]) &&
            (row[f] !== "" ||
              result.item.version > 1 ||
              lost.sent.some((was) => storedAsSent(f, was, stored)))
        );
        if (lost && edited.length > 0) {
          // Somebody has changed it since it was stored: theirs to settle.
          if (result.item.version > 1) {
            // What was stored at first. A field that matches no send is one
            // they changed; which send was stored is not known, so one that
            // differs from mine is taken and the field is asked about.
            const base = { ...lost.sent.at(-1)!, id: stored.id };
            for (const f of writable as readonly (keyof Row)[])
              if (lost.sent.some((was) => storedAsSent(f, was, stored)))
                base[f] = stored[f];
              else
                base[f] = (lost.sent.find((was) => was[f] !== row[f]) ?? base)[
                  f
                ];
            addConflict({
              kind: "update",
              base,
              mine: { ...row, id: stored.id },
              theirs: result.item,
            });
          } else
            updates.push({
              record: result.item,
              row: stored,
              patch: bodyOf(row, edited as string[]) as Partial<Row>,
            });
        }
      } else if ("error" in result) {
        failures.push(`${label(row)}: ${result.error}`);
        // A refused resend says nothing about the first send (an expired
        // session is refused before the key is looked at), so the key is kept
        // until the server calls it spent.
        const key =
          result.lostKey ??
          (result.code === "idempotency_key_reused" ? undefined : lost?.key);
        typed = {
          row,
          ...(key ? { lost: { key, sent: [...(lost?.sent ?? []), row] } } : {}),
        };
      }
    }
    if (created.length > 0) setPinned((all) => [created, ...all]);
    for (const { row, patch } of plan.updates) {
      const record = recordOf(row.id);
      if (record) updates.push({ record, row, patch });
    }
    for (const { record, row, patch } of updates) {
      const body = toBody(patch, "update");
      if (typeof body === "string") {
        failures.push(`${label(row)}: ${body}`);
        typed = { row: { ...row, ...patch } };
        continue;
      }
      const result = await update(record, body, { source });
      if (result.ok) wrote = true;
      else if ("conflict" in result)
        addConflict({
          kind: "update",
          base: row,
          mine: { ...row, ...patch },
          theirs: result.conflict,
        });
      else {
        failures.push(`${label(row)}: ${result.error}`);
        typed = { row: { ...row, ...patch } };
      }
    }
    for (const row of plan.deletes) {
      const record = recordOf(row.id);
      if (!record) continue;
      const failure = await removeRecord(record);
      if (failure) failures.push(failure);
      else wrote = true;
    }
    setBusy(false);
    // One row was typed and it was refused: give it back to put right.
    const giveBack = source === "ui" && typed !== null;
    setProblems({ from: giveBack ? "rule" : "send", lines: failures });
    if (giveBack) setRefused(typed);
    if (wrote) onWritten();
  };

  /** Mine over theirs: only the fields I changed are sent. */
  const keepMine = async (chosen: Pending<Rec, Row>) => {
    setBusy(true);
    if (chosen.kind === "delete") {
      const failure = await removeRecord(chosen.theirs);
      if (failure) setFailures([failure]);
      else onWritten();
    } else {
      const { merged, mineOnly, both } = rebase(
        chosen.base,
        chosen.mine,
        toRow(chosen.theirs)
      );
      const fields = [...mineOnly, ...both] as string[];
      // Nothing left to send when they made the same change.
      if (fields.length > 0) {
        const body = toBody(bodyOf(merged, fields) as Partial<Row>, "update");
        if (typeof body === "string") setFailures([body]);
        else {
          const result = await update(chosen.theirs, body);
          if (result.ok) onWritten();
          else if ("conflict" in result)
            // Overtaken again: asked again, ahead of the rest.
            setConflicts((all) => [
              { ...chosen, theirs: result.conflict },
              ...all,
            ]);
          else setFailures([result.error]);
        }
      }
    }
    setBusy(false);
  };

  // What "Save mine over theirs" would leave stored, and why it cannot be.
  const merged =
    pending?.kind === "update"
      ? rebase(pending.base, pending.mine, toRow(pending.theirs))
      : null;
  const kept = merged?.merged ?? null;
  const keptProblem = (() => {
    if (!merged) return null;
    const fields = [...merged.mineOnly, ...merged.both] as string[];
    const body = toBody(
      bodyOf(merged.merged, fields) as Partial<Row>,
      "update"
    );
    return (
      rowProblem?.(merged.merged) ?? (typeof body === "string" ? body : null)
    );
  })();

  const latest = records.reduce<Rec | null>(
    (newest, r) => (!newest || r.updated_at > newest.updated_at ? r : newest),
    null
  );

  return (
    <div className="space-y-3" data-ui-bridge-id={uiBridgeId}>
      {combined && (
        <div
          ref={combiningNote}
          role="note"
          // Focused when the dialog closes, so it is read out and the table
          // holding the open row comes next.
          tabIndex={-1}
          aria-labelledby={`${combiningId}-text`}
          aria-describedby={
            combined.both.length > 0 ? `${combiningId}-both` : undefined
          }
          className="space-y-1 rounded-md border border-border bg-muted/40 p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-ui-bridge-id={`${uiBridgeId}.combining`}
        >
          <p id={`${combiningId}-text`} className="text-foreground">
            “{label(combined.row)}” is open with your changes on top of theirs.
            What only they changed is kept. Check it, then choose Done.
          </p>
          {combined.both.length > 0 && (
            <div id={`${combiningId}-both`} className="space-y-1">
              <p className="font-medium text-foreground">
                You both changed these. The editor holds yours:
              </p>
              <ul className="list-disc pl-5 text-muted-foreground">
                {table.fields
                  .filter(
                    (f) =>
                      combined.both.includes(f.field) ||
                      (f.kind === "money" &&
                        combined.both.includes(f.currencyField))
                  )
                  .map((f) => (
                    <li key={f.field}>
                      {f.label}: yours {cellText(f, combined.row)} · theirs{" "}
                      {cellText(f, combined.theirs)}
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <RecordTable
        table={table}
        rows={rows}
        canEdit={canEdit}
        rowEditable={rowEditable}
        busy={busy}
        rowSchema={descriptor?.schemas.create}
        onChange={apply}
        onEditingChange={editorChanged}
        reopen={combined ?? reopened}
        uiBridgeId={`${uiBridgeId}.table`}
        newRowFirst={newRowFirst}
      />
      {problems.lines.length > 0 && (
        <ul
          role="alert"
          className="space-y-1 text-sm text-destructive"
          data-ui-bridge-id={`${uiBridgeId}.errors`}
        >
          {problems.lines.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      {latest && (
        <ChangeLogPanel
          resource={resource}
          recordId={null}
          updatedBy={latest.updated_by}
          updatedAt={latest.updated_at}
          uiBridgeId={`${uiBridgeId}.history`}
        />
      )}
      {pending && (
        <ConflictDialog
          open
          // What "keep mine" would write: my changes, on their version.
          mine={kept ? describe(kept) : "(removed)"}
          theirs={describe(toRow(pending.theirs))}
          theirsBy={pending.theirs.updated_by}
          theirsAt={pending.theirs.updated_at}
          keepMineBlocked={keptProblem ? [keptProblem] : []}
          onKeepMine={() => {
            settle();
            void keepMine(pending);
          }}
          onTakeTheirs={settle}
          // An update reopens its row, merged; a removal has nothing to
          // combine, and their version is already in the table.
          onMerge={() => {
            settle();
            if (pending.kind !== "update") return;
            setCombining(pending);
            focusAfterRender(combiningNote);
          }}
          uiBridgeId={`${uiBridgeId}.conflict`}
        />
      )}
    </div>
  );
}
