"use client";

/**
 * The project's exchange rates: what one unit of each other currency is worth
 * in the base currency, entered by hand. They add a converted figure beside
 * the totals, and convert nothing that is stored.
 *
 * They are a field of the project's settings, which are saved whole, so the
 * read and the write belong to `BaseCurrency`: this holds only what is being
 * typed, and hands the finished rates to `save`.
 */

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  rateProblem,
  rateRows,
  rateText,
  ratesToStore,
  type RateRow,
} from "../../_lib/fx";
import { formatDay } from "../../_lib/timeline";

const BLANK: RateRow = { currency: "", rate: "", asOf: "" };

export function ExchangeRates({
  base,
  stored,
  needed,
  canEdit,
  busy,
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
  /** Writes the rates; the sentence saying why not, or null once saved. */
  save: (rates: Record<string, unknown>) => Promise<string | null>;
}) {
  const [draft, setDraft] = useState<RateRow[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const id = useId();

  useEffect(() => {
    if (draft === null && returnFocus.current) {
      returnFocus.current = false;
      button.current?.focus();
    }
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
    setDraft(start.length > 0 ? start : [BLANK]);
  };
  const close = () => {
    returnFocus.current = true;
    setDraft(null);
    setError(null);
  };
  const change = (at: number, patch: Partial<RateRow>) => {
    setError(null);
    setDraft(
      (was) => was?.map((r, i) => (i === at ? { ...r, ...patch } : r)) ?? null
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (draft === null || saving) return;
    // A currency offered because it has no rate may be left without one.
    const filled = draft.filter(
      (r) => r.rate.trim() !== "" || !needed.includes(r.currency)
    );
    const problem = rateProblem(filled, base);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    const refused = await save(ratesToStore(filled, stored));
    setSaving(false);
    if (refused) setError(refused);
    else close();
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
      {draft.map((row, at) => {
        const name = row.currency.trim().toUpperCase() || "the new currency";
        return (
          // Rows have no identity of their own, and only the last is added.
          <div key={at} className="flex flex-wrap items-center gap-2">
            <span aria-hidden>1</span>
            <Input
              aria-label="Currency"
              autoFocus={at === draft.length - 1}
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
              onClick={() => {
                setError(null);
                setDraft(draft.filter((_r, i) => i !== at));
              }}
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
          onClick={() => setDraft([...draft, BLANK])}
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
