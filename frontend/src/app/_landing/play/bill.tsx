import type { ReactNode } from "react";

import { NEW_TOTAL_COST } from "../film/project";
import { usd } from "./figures";
import { costOf, type TeamState } from "./rules";
import {
  BILL_NOTE,
  BUTTONS,
  HALVORN_BILL,
  IN_ALL,
  TERMS,
  yourBill,
  type BillRow,
  type YourBillGroup,
} from "./words";

/** The bills of both companies, in one form: two sums with what they are made of, and both together. */

const Row = ({ name, amount }: Pick<BillRow, "name" | "amount">) => (
  <p className="qp-row">
    <span>{name}</span>
    <span>{usd(amount)}</span>
  </p>
);
function Sum({
  name,
  amount,
  text,
  children,
}: BillRow & { children?: ReactNode }) {
  return (
    <section className="qp-sum">
      <h3 className="qp-row">
        <span>{name}</span> <span>{usd(amount)}</span>
      </h3>
      <p className="qp-small">{text}</p>
      {children}
    </section>
  );
}
const InAll = ({ name, amount }: Pick<BillRow, "name" | "amount">) => (
  <p className="qp-row qp-total">
    <span>{name}</span>
    <span>{usd(amount)}</span>
  </p>
);

const Line = ({ name, amount, text }: BillRow) => (
  <div className="qp-line">
    <Row name={name} amount={amount} />
    <p className="qp-small">{text}</p>
  </div>
);
/** A group with more than one line opens; a single line stands there as it is. */
function Group({
  group: { name, amount, lines },
  isOpen,
}: {
  group: YourBillGroup;
  isOpen: boolean;
}) {
  const [only] = lines;
  if (lines.length === 1 && only) return <Line {...only} />;
  return (
    <details open={isOpen}>
      <summary>
        <span className="qp-row">
          <span>{name}</span> <span>{usd(amount)}</span>
        </span>
      </summary>
      {lines.map((row) => (
        <Line key={row.line} {...row} />
      ))}
    </details>
  );
}

export const YourBill = ({
  s,
  isOpen = false,
  onFigures,
}: {
  s: TeamState;
  /** Every line at once: whoever asks for the bill at a stop presses only once. */
  isOpen?: boolean;
  /** Leads to "How we chose the figures"; at a stop that stands directly below. */
  onFigures?: () => void;
}) => (
  <div className="qp-bill qp-y">
    {yourBill(s).map(({ sum, groups, ...row }) => (
      <Sum key={sum} {...row}>
        {groups.map((group) => (
          <Group key={group.group} group={group} isOpen={isOpen} />
        ))}
      </Sum>
    ))}
    <InAll name={IN_ALL.you} amount={costOf(s)} />
    <p className="qp-small">{BILL_NOTE}</p>
    {onFigures ? (
      <button type="button" className="qp-link" onClick={onFigures}>
        {BUTTONS.figures}
      </button>
    ) : null}
  </div>
);

/** What Halvorn pays, what is in it, and what is extra. */
export const HalvornBill = () => (
  <div className="qp-bill qp-h">
    {HALVORN_BILL.map(({ sum, lines, ...row }) => (
      <Sum key={sum} {...row}>
        {lines.map((line) => (
          <div className="qp-line" key={line.name}>
            <Row {...line} />
          </div>
        ))}
      </Sum>
    ))}
    <InAll name={IN_ALL.halvorn} amount={NEW_TOTAL_COST} />
    <ul className="qp-terms">
      {TERMS.map(({ name, text }) => (
        <li key={name}>
          <b>{name}:</b> {text}
        </li>
      ))}
    </ul>
  </div>
);
