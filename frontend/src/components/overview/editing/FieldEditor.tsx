"use client";

/**
 * One field of a record, as an input — the editor primitive `RecordTable`
 * builds its rows from. The kind comes from the registry declaration, so a
 * money field is always an amount beside its currency, a decimal is always
 * typed as exact text, a flag is always a checkbox with the reader's words
 * for yes and no, a date is the browser's date picker, and a select lists
 * its choices by label.
 */

import type { RowText } from "./fields";
import type { FieldDeclaration } from "./registry";

// The width is left out of the base: a width utility added beside `w-full`
// does not reliably beat it (the stylesheet's order decides, not the class
// list), which is how the currency box of a money field once swallowed the
// row. Each use below states its own width.
const INPUT_BASE =
  "rounded-md border bg-background px-2 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const INPUT = `w-full min-w-0 ${INPUT_BASE}`;

export function FieldEditor<Row>({
  field,
  text,
  onChange,
  error,
  errorId,
  uiBridgeId,
}: {
  field: FieldDeclaration<Row>;
  text: RowText;
  onChange: (next: RowText) => void;
  error: string | null;
  /** The id of the element that says `error`, for `aria-describedby`. */
  errorId: string;
  uiBridgeId: string;
}) {
  const border = error ? "border-destructive" : "border-border";
  const described = error
    ? { "aria-invalid": true as const, "aria-describedby": errorId }
    : {};
  const value = (key: string) => {
    const v = text[key];
    return typeof v === "string" ? v : "";
  };
  const set = (key: string, v: string | boolean) =>
    onChange({ ...text, [key]: v });

  if (field.kind === "flag") {
    return (
      <label className="inline-flex min-h-9 items-center gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          checked={text[field.field] === true}
          onChange={(e) => set(field.field, e.target.checked)}
          data-ui-bridge-id={uiBridgeId}
          {...described}
        />
        {field.yes}
      </label>
    );
  }

  if (field.kind === "select") {
    return (
      <select
        aria-label={field.label}
        value={value(field.field)}
        onChange={(e) => set(field.field, e.target.value)}
        className={`${INPUT} ${border}`}
        data-ui-bridge-id={uiBridgeId}
        {...described}
      >
        {(!field.required || value(field.field) === "") && (
          <option value="">{field.emptyLabel ?? "—"}</option>
        )}
        {field.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }

  if (field.kind === "money") {
    return (
      // The cell is only as wide as its table column leaves it, so the pair
      // claims a floor: the amount takes everything the currency does not
      // (never under 8rem — room for 12,345.67), the currency a fixed 6rem.
      <div className="flex min-w-[15rem] gap-1">
        <input
          aria-label={`${field.label}, amount`}
          inputMode="decimal"
          value={value(field.field)}
          onChange={(e) => set(field.field, e.target.value)}
          className={`${INPUT_BASE} ${border} min-w-[8rem] flex-1 text-right tabular-nums`}
          data-ui-bridge-id={`${uiBridgeId}.amount`}
          {...described}
        />
        <input
          aria-label={`${field.label}, currency`}
          value={value(field.currencyField)}
          maxLength={3}
          placeholder="EUR"
          onChange={(e) =>
            set(field.currencyField, e.target.value.toUpperCase())
          }
          className={`${INPUT_BASE} ${border} w-24 shrink-0 uppercase`}
          data-ui-bridge-id={`${uiBridgeId}.currency`}
          {...described}
        />
      </div>
    );
  }

  return (
    <input
      aria-label={field.label}
      type={field.kind === "date" ? "date" : "text"}
      inputMode={field.kind === "decimal" ? "decimal" : undefined}
      placeholder={field.placeholder}
      value={value(field.field)}
      onChange={(e) => set(field.field, e.target.value)}
      className={`${INPUT} ${border} ${
        field.kind === "decimal" ? "text-right tabular-nums" : ""
      } ${field.kind === "code" ? "font-mono text-xs" : ""}`}
      data-ui-bridge-id={uiBridgeId}
      {...described}
    />
  );
}
