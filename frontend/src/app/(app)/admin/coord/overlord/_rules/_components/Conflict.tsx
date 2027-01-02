"use client";

import { ActionButton } from "../../_shared/ActionButton";
import { Panel } from "../../_shared/Panel";
import { changeWords, KIND_WORDS } from "../_lib/changeWords";
import { onTopOf } from "../_lib/conflict";
import { creditOf } from "../_lib/entryHistory";
import { comparedParts } from "../_lib/entryParts";
import type { Texts } from "../_lib/entryParts";
import { withWords } from "../_lib/entryUpdates";
import { changeKind } from "../_lib/ruleCompare";
import { draftOf, RULES_DOCUMENT } from "../_lib/ruleModel";
import type { Draft, Entry, OverlordDocument } from "../_lib/ruleModel";
import { ComparedParts } from "./EntryCompare";

/**
 * Somebody else changed an entry while you wrote: whose text counts, where both of
 * you changed it? Nothing is saved here.
 */
export function Conflict({
  document,
  opened,
  theirs,
  yours,
  words = "",
  names,
  now,
  busy,
  onGoOn,
  onKeep,
}: {
  document: OverlordDocument;
  /** The entry as it read when you began to write. */
  opened: Entry;
  /** The entry as it reads now. */
  theirs: Entry;
  yours: Draft;
  /** What you wrote beside it as your own words. */
  words?: string;
  /** What a heading or a rule is called, by its id. */
  names: (id: string) => string;
  now: number;
  busy: boolean;
  /** Gives the form your text on top of the entry as it reads now. */
  onGoOn: (draft: Draft) => void;
  onKeep: () => void;
}) {
  const id =
    document === RULES_DOCUMENT ? "overlord-rules" : "overlord-training";
  const mine = onTopOf(draftOf(opened), yours, draftOf(theirs));
  const said = words.trim() ? [{ date: "", text: words.trim() }] : [];
  const changes = (before: Texts, after: Texts) =>
    comparedParts(document, before, after, names, new Date(now)).filter(
      ({ changed }) => changed
    );
  const ofYou = changes(theirs, {
    ...mine,
    words: withWords(theirs.words, said),
  });
  const onlyOfThem = changes(opened, theirs).filter(
    ({ field }) => !ofYou.some((part) => part.field === field)
  );
  return (
    <Panel
      heading="Somebody changed this while you wrote"
      data-testid={`${id}-conflict`}
    >
      <p className="max-w-prose break-words">
        {changeWords(
          KIND_WORDS[changeKind(opened, theirs) ?? "changed"],
          creditOf(opened, theirs, null),
          now
        )}
      </p>
      <ComparedParts
        parts={onlyOfThem}
        beforeHeading="When you began to write"
        nowHeading="As it reads now"
      />
      <ComparedParts
        parts={ofYou}
        beforeHeading="As it reads now"
        nowHeading="What you wrote"
      />
      {theirs.state === "deleted" && (
        <p className="max-w-prose">
          If you go on and save your text, it is in force again.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <ActionButton
          id={`${id}-use-mine`}
          label="Go on with mine"
          does="Opens the form with your text in it. What you did not change reads as it does now. Nothing is saved yet."
          effect="read"
          disabled={busy}
          onPress={() => onGoOn(mine)}
        />
        <ActionButton
          id={`${id}-keep-theirs`}
          label="Keep theirs"
          does="Drops what you wrote."
          effect="read"
          disabled={busy}
          onPress={onKeep}
        />
      </div>
    </Panel>
  );
}
