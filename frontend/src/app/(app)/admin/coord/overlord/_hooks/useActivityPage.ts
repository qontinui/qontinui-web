"use client";

/** What the Activity page knows, and what you have chosen on it. */

import { useRef, useState } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import type { ActivityHours } from "@/lib/api/operations/overlordActivity";
import {
  groupsOf,
  stillListed,
  withHeld,
  type LineFilter,
} from "../_lib/activityLines";
import { saidBefore } from "../_lib/answerForm";
import {
  isClosedList,
  lineElement,
  linesIn,
  listElement,
  type ClosedList,
  type Line,
  type ListName,
} from "../_lib/lists";
import type { FollowUpsRead } from "../_lib/listWords";
import { commentOn } from "../_lib/saidWords";
import { windowFor } from "../_lib/windows";
import { useOverlordDocument } from "../_rules/_hooks/useOverlordDocument";
import { COMMENTS_DOCUMENT } from "../_rules/_lib/ruleModel";
import { useActivity } from "../_shared/useActivity";
import { useLastVisit } from "../_shared/useLastVisit";
import { useArrival } from "./useArrival";
import { useCorrections } from "./useCorrections";
import { useJump } from "./useJump";
import { useLookAgain } from "./useLookAgain";
import { useNow } from "./useNow";
import { useOpened } from "./useOpened";

/** What you ask the page for. */
interface Tools {
  hours: ActivityHours;
  /** Only what is new since the last visit. */
  sinceVisit: boolean;
  query: string;
}

const AT_FIRST: Tools = { hours: 24, sinceVisit: false, query: "" };
/** Until an answer says how far back coord can be read. */
const LONGEST: ActivityHours = 720;

export function useActivityPage() {
  const now = useNow();
  const phone = !useMediaQuery("(min-width: 768px)");
  /** There is room beside the list, so some line is always open there. */
  const wide = useMediaQuery("(min-width: 1800px)", false);
  const lastVisit = useLastVisit("activity");
  const jumpTo = useJump();

  const [tools, setTools] = useState(AT_FIRST);
  const [longest, setLongest] = useState(LONGEST);
  const [boxes, setBoxes] = useState<Partial<Record<ClosedList, boolean>>>({});
  // They are many, so they are read when somebody wants to see or to search them.
  const [withFollowUps, setWithFollowUps] = useState(false);
  const change = (to: Partial<Tools>) => {
    setTools((all) => ({ ...all, ...to }));
    if (to.query || to.sinceVisit) setWithFollowUps(true);
  };
  const setBox = (list: ClosedList, open: boolean) => {
    setBoxes((all) => ({ ...all, [list]: open }));
    if (open && list === "follow_ups") setWithFollowUps(true);
  };

  const since = tools.sinceVisit ? lastVisit : null;
  const hours = windowFor(tools.hours, since, now, longest);
  const writing = useRef(false);
  const view = useActivity(
    { hours, followUps: withFollowUps },
    { paused: writing }
  );
  const { activity } = view;
  if (activity !== null && activity.longest !== longest) {
    setLongest(activity.longest);
  }
  const followUps: FollowUpsRead = view.followUps
    ? "listed"
    : view.failed
      ? "failed"
      : "reading";

  const comments = useOverlordDocument(COMMENTS_DOCUMENT);
  const corrections = useCorrections(comments, view.refresh);
  const looks = useLookAgain();

  const opened = useOpened(({ id }) => corrections.of(id) !== null);
  const listed = activity
    ? linesIn(activity).map((l) => corrections.shown(l, activity.read_at))
    : [];
  // A line you hold stays as it was, except for a newer verdict. Not while you write:
  // what you send names the verdict that stood there when you opened the form.
  const held = opened.held.map((line) => {
    const now = listed.find(({ id }) => id === line.id);
    return now && opened.formOf(line) === null
      ? { ...line, verdict: now.verdict }
      : corrections.shown(line, line.verdict?.at ?? null);
  });
  const filter: LineFilter = { query: tools.query, since };
  const groups = groupsOf(withHeld(listed, held), filter);

  const visible = groups
    .filter(({ list }) => !isClosedList(list) || boxes[list])
    .flatMap(({ lines }) => lines);
  const open =
    (opened.chosen && stillListed(visible, opened.chosen)) ??
    (wide ? visible[0] : undefined) ??
    null;
  writing.current = open !== null && opened.formOf(open) !== null;

  const { wanted, arrival } = useArrival(
    view,
    () => {
      change({ hours: longest });
      setWithFollowUps(true);
    },
    (line) => {
      // You may have opened something else while the page looked further back.
      if (opened.chosen !== null) return;
      if (isClosedList(line.group)) setBox(line.group, true);
      opened.arrive(line);
      jumpTo(lineElement(line.id));
    }
  );

  return {
    now,
    phone,
    wide,
    activity,
    /** Why the newest read failed; null when it did not. */
    error: view.error,
    technical: view.technical,
    followUps,
    comments,
    corrections,
    looks,
    tools: { ...tools, hours },
    longest,
    lastVisit,
    change,
    filter,
    groups,
    boxes,
    setBox,
    open,
    formOf: opened.formOf,
    choose: opened.choose,
    write: opened.write,
    toggle: (line: Line) =>
      opened.choose(line.id === open?.id && !wide ? null : line),
    /** Opens the form, filled with what you said before. */
    correct: (line: Line) => {
      const comment = commentOn(line.id, comments.entries);
      opened.write(line, opened.formOf(line) ?? saidBefore(line, comment));
    },
    /** "Settled" in the row: opens the line, too, which says what came of it. */
    settle: async (line: Line) => {
      opened.choose(line);
      await corrections.agree(line, null);
    },
    /** The overlord has looked at the session again since this line, which is held. */
    isOutdated: (line: Line) => {
      const newest = stillListed(listed, line);
      return newest !== undefined && newest.id !== line.id;
    },
    /** The decision that the address named, where another look stands for it. */
    cameFor: (line: Line) =>
      arrival.state === "found" && arrival.line.id === line.id
        ? wanted.decision
        : null,
    missing: arrival.state === "missing",
    showList: (list: ListName) => {
      if (isClosedList(list)) setBox(list, true);
      jumpTo(listElement(list));
    },
    refresh: async () => {
      await Promise.all([view.refresh(), comments.refresh()]);
    },
  };
}

export type ActivityPage = ReturnType<typeof useActivityPage>;
