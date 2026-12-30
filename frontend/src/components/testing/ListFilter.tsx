"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface ListFilterProps {
  name: string;
  /** The choice that filters nothing. */
  all: string;
  value: string;
  onChange: (value: string) => void;
  options: [value: string, text: string][];
  /** Why there are no options. */
  note?: string;
}

/** One choice above a list. */
export function ListFilter({
  name,
  all,
  value,
  onChange,
  options,
  note,
}: ListFilterProps) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={name}
        className="w-[220px] bg-surface-canvas/50 border-border-default"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-w-[min(40rem,90vw)]">
        <SelectItem value="all">{all}</SelectItem>
        {options.map(([option, text]) => (
          <SelectItem key={option} value={option}>
            {text}
          </SelectItem>
        ))}
        {note && (
          <SelectItem value="note" disabled>
            {note}
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  );
}
