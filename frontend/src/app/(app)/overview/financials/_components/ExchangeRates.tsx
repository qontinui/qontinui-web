"use client";

/**
 * The project's exchange rates: what one unit of each other currency is worth
 * in the base currency, entered by hand. They add a converted figure beside
 * the totals, and convert nothing that is stored.
 *
 * They are a field of the project's settings, which are saved whole, so the
 * read and the write belong to `BaseCurrency`. So does what is being typed: it
 * outlives this control, which goes away while the settings are re-read.
 */

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  rateProblem,
  rateRows,
  rateText,
  type RateRow,
  type RatesDraft,
} from "../../_lib/fx";
import { formatDay } from "../../_lib/timeline";

const BLANK: RateRow = { currency: "", rate: "", asOf: "" };

export function ExchangeRates({
  base,
  stored,
  needed,
  canEdit,
  busy,
  draft,
  onDraft,
  save,
}: {
  base: string;
  /** `settings.fx_rates`. */
  stored: Record<string, unknown>;
  /** Currencies the project has money in and no usable rate for. */
  needed: string[];
  canEdit: boolean;
  /** Another save of the same settings is under way. */
  busy: boolean;
  /** What is being typed; null while the editor is closed. */
  draft: RatesDraft | null;
  onDraft: (draft: RatesDraft | null) => void;
  /** Writes the rates and closes the editor; or the sentence saying why not,
   *  null where that is said elsewhere. `blank`: rows offered for a currency
   *  that needs a rate and left without one. */
  save: (rows: RateRow[], blank: RateRow[]) => Promise<string | null>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const id = useId();

  useEffect(() => {
    if (draft === null && wasOpen.current) button.current?.focus();
    wasOpen.current = draft !== null;
  }, [draft]);

  const rows = rateRows(stored);
  const open = () => {
    const listed = new Set(rows.map((r) => r.currency));
    const start = [
      ...rows,
      ...needed
        .filter((code) => !listed.has(code))
        .map((currency) => ({ ...BLANK, currency })),
    ];
    setError(null);
    onDraft({
      base,
      opened: stored,
      rows: start.length > 0 ? start : [BLANK],
    });
  };
  const close = () => {
    onDraft(null);
    setError(null);
  };
  const type = (rows: RateRow[]) => {
    setError(null);
    if (draft) onDraft({ ...draft, rows });
  };
  const change = (at: number, patch: Partial<RateRow>) => {
    if (draft)
      type(draft.rows.map((r, i) => (i === at ? { ...r, ...patch } : r)));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (draft === null || saving) return;
    // A currency offered because it has no rate may be left without one.
    const left = (r: RateRow) =>
      r.rate.trim() === "" && needed.includes(r.currency);
    const filled = draft.rows.filter((r) => !left(r));
    const problem = rateProblem(filled, base);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    const refused = await save(filled, draft.rows.filter(left));
    setSaving(false);
    setError(refused);
  };

  if (draft === null) {
    if (!canEdit && rows.length === 0 && needed.length === 0) return null;
    return (
      <div
        className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1"
        data-ui-bridge-id="overview.costs.rates"
      >
        <span className="text-muted-foreground">Exchange rates</span>
        <span
          className="text-foreground"
          data-ui-bridge-id="overview.costs.rates.value"
        >
          {rows.length === 0
            ? "None entered"
            : rows
                .map((r) =>
                  r.rate === ""
                    ? `${r.currency}: can’t be read`
                    : rateText(r, base, formatDay)
                )
                .join(", ")}
        </span>
        {canEdit && (
          <Button
            ref={button}
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={open}
            data-ui-bridge-id="overview.costs.rates.change"
          >
            {rows.length === 0 ? "Add rates" : "Change rates"}
          </Button>
        )}
      </div>
    );
  }

  return (
    <form
      className="mt-3 space-y-2"
      onSubmit={(event) => void submit(event)}
      noValidate
      aria-describedby={error ? `${id}-error` : undefined}
      data-ui-bridge-id="overview.costs.rates.form"
    >
      <p className="text-muted-foreground">
        What one unit of each currency is worth in {base}.
      </p>
      {draft.rows.map((row, at) => {
        const name = row.currency.trim().toUpperCase() || "the new currency";
        return (
          // Rows have no identity of their own, and only the last is added.
          <div key={at} className="flex flex-wrap items-center gap-2">
            <span aria-hidden>1</span>
            <Input
              aria-label="Currency"
              autoFocus={at === draft.rows.length - 1}
              value={row.currency}
              placeholder="USD"
              autoComplete="off"
              spellCheck={false}
              readOnly={saving}
              onChange={(e) => change(at, { currency: e.target.value })}
              className="w-20 uppercase"
              data-ui-bridge-id={`overview.costs.rates.${at}.currency`}
            />
            <span aria-hidden>=</span>
            <Input
              aria-label={`${base} for one ${name}`}
              inputMode="decimal"
              value={row.rate}
              placeholder="0.92"
              autoComplete="off"
              readOnly={saving}
              onChange={(e) => change(at, { rate: e.target.value })}
              className="w-32 text-right tabular-nums"
              data-ui-bridge-id={`overview.costs.rates.${at}.rate`}
            />
            <span>{base}</span>
            <label className="flex items-center gap-2 text-muted-foreground">
              on
              <Input
                type="date"
                aria-label={`Day of the rate for ${name}`}
                value={row.asOf}
                readOnly={saving}
                onChange={(e) => change(at, { asOf: e.target.value })}
                className="w-40"
                data-ui-bridge-id={`overview.costs.rates.${at}.as-of`}
              />
            </label>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving}
              aria-label={`Remove the rate for ${name}`}
              onClick={() => type(draft.rows.filter((_r, i) => i !== at))}
              data-ui-bridge-id={`overview.costs.rates.${at}.remove`}
            >
              Remove
            </Button>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={saving}
          onClick={() => type([...draft.rows, BLANK])}
          data-ui-bridge-id="overview.costs.rates.add"
        >
          Add a currency
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={saving || busy}
          data-ui-bridge-id="overview.costs.rates.save"
        >
          {saving ? "Saving…" : "Save rates"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={saving}
          onClick={close}
          data-ui-bridge-id="overview.costs.rates.cancel"
        >
          Cancel
        </Button>
      </div>
      {error && (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-destructive"
          data-ui-bridge-id="overview.costs.rates.problem"
        >
          {error}
        </p>
      )}
    </form>
  );
}
