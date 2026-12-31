"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type RefObject,
} from "react";

import { useMediaQuery } from "@/hooks/use-media-query";

import { Desk, FINISHED } from "../film/desk";
import { DAILY, PRODUCT, money } from "../film/project";
import { Timeline } from "../film/timeline";
import { useReady } from "../use-ready";
import {
  PART_IDS,
  TARGETS,
  askedNow,
  changesOf,
  largerLeft,
  nextStatus,
  planOf,
  reduce,
  statusText,
  suggestionsLeft,
  type Note,
  type PartId,
  type Target,
} from "./model";
import "./try-it.css";

/**
 * "Now you try it": the film's last scene, live. The example project's page on day 14, with its
 * screenshot to point at, a field to say what should change, and a new timeline and cost when the
 * change is a large one. Everything happens in the visitor's browser; the page says so.
 */

const TODAY = DAILY[DAILY.length - 1]?.day ?? 14;
type Boxes = Partial<
  Record<PartId, { x: number; y: number; w: number; h: number }>
>;

/** Where each `data-part` of the drawn screen lies inside its frame, kept up to date as it changes. */
function useBoxes(
  frame: RefObject<HTMLDivElement | null>,
  changed: unknown
): Boxes {
  const [boxes, setBoxes] = useState<Boxes>({});
  const measure = useCallback(() => {
    const el = frame.current;
    if (!el) return;
    const base = el.getBoundingClientRect();
    const found: Boxes = {};
    for (const id of PART_IDS) {
      const r = el
        .querySelector(`[data-part="${id}"]`)
        ?.getBoundingClientRect();
      if (r && r.width > 0)
        found[id] = {
          x: r.left - base.left,
          y: r.top - base.top,
          w: r.width,
          h: r.height,
        };
    }
    setBoxes(found);
  }, [frame]);
  useLayoutEffect(measure, [measure, changed]);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // The page's own type can come later than the script, and nothing here need change its size with it.
    void document.fonts?.ready.then(measure);
    return () => observer.disconnect();
  }, [frame, measure]);
  return boxes;
}

/** Follows `target` smoothly over `ms`; jumps for visitors who asked for less motion. */
function useGlide(target: number, ms = 700): number {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (from.current === target) return;
    const begin = from.current;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      from.current = target;
      setValue(target);
      return;
    }
    let frame = 0;
    let started = 0;
    const step = (now: number) => {
      started ||= now;
      const share = Math.min(1, (now - started) / ms);
      const eased = 1 - (1 - share) ** 3;
      from.current = begin + (target - begin) * eased;
      setValue(share < 1 ? from.current : target);
      if (share < 1) frame = requestAnimationFrame(step);
      else from.current = target;
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, ms]);
  return value;
}

function Steps({ note }: { note: Note }) {
  const reached = ["sent", "planned", "building", "done"].indexOf(note.status);
  if (reached < 0) return null;
  return (
    <span className="ql-try-steps" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <i key={i} data-on={i <= reached || undefined} />
      ))}
    </span>
  );
}

export function TryIt() {
  const ready = useReady();
  const [notes, dispatch] = useReducer(reduce, []);
  const [target, setTarget] = useState<Target | null>("slides");
  const [text, setText] = useState(suggestionsLeft("slides", [])[0] ?? "");
  const [view, setView] = useState<"screen" | "timeline">("screen");
  const [said, setSaid] = useState("");
  const compact = useMediaQuery("(max-width: 700px)", false);
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const fieldId = useId();

  const changes = useMemo(() => changesOf(notes), [notes]);
  const proposed = askedNow(notes);
  const plan = planOf(notes, false);
  const next = planOf(notes, true);
  const finish = useGlide(next.finish);
  const agreedFinish = useGlide(plan.finish);
  const agreedCost = useGlide(plan.cost);
  const boxes = useBoxes(frameRef, `${[...changes].join()} ${compact} ${view}`);
  const newest = next.phases.length;
  const arriving = useGlide(newest);

  // Each note moves on by itself.
  useEffect(() => {
    const timers = notes.flatMap((note) => {
      const step = nextStatus(note);
      if (!step) return [];
      return [
        window.setTimeout(() => {
          dispatch({ type: "advance", id: note.id });
          if (step.status === "proposed") setView("timeline");
          if (
            ["done", "yours", "proposed"].includes(step.status) ||
            (step.status === "planned" && note.suggestion?.stops)
          ) {
            setSaid(
              `${TARGETS[note.target].label}: ${step.status === "proposed" ? "this is a larger change, with a new timeline and cost." : statusText({ ...note, status: step.status })}`
            );
          }
        }, step.after),
      ];
    });
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [notes]);

  // The buttons people press here go away with the press, so the focus moves to the heading that
  // takes their place. A larger change needs a decision and takes it as well.
  const focusHeading = () =>
    requestAnimationFrame(() =>
      headingRef.current?.focus({ preventScroll: true })
    );
  const asking = proposed?.id;
  useEffect(() => {
    if (!asking) return;
    // Someone who has gone on to another part of the page stays there; the change is spoken as well.
    const at = document.activeElement;
    if (at && at !== document.body && !rootRef.current?.contains(at)) return;
    headingRef.current?.focus({ preventScroll: true });
    const panel = panelRef.current?.getBoundingClientRect();
    if (panel && panel.bottom > 0 && panel.top < window.innerHeight)
      panelRef.current?.scrollIntoView({ block: "nearest" });
  }, [asking]);

  const pick = (
    to: Target,
    byKeyboard: boolean,
    words = suggestionsLeft(to, notes)[0] ?? ""
  ) => {
    setTarget(to);
    setText(words);
    if (to !== "project") setView("screen");
    if (byKeyboard) requestAnimationFrame(() => fieldRef.current?.focus());
    else
      requestAnimationFrame(() =>
        panelRef.current?.scrollIntoView({
          block: "nearest",
          behavior: "smooth",
        })
      );
  };
  const send = () => {
    if (!target || !text.trim()) return;
    dispatch({ type: "send", target, text });
    setSaid(`${TARGETS[target].label}: sent.`);
    setTarget(null);
    focusHeading();
    // On a phone the screenshot is above the field; the change happens there.
    frameRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const decide = (agree: boolean) => {
    if (!proposed) return;
    dispatch({ type: "decide", id: proposed.id, agree });
    setSaid(
      agree
        ? "Agreed. The new timeline and cost are in place."
        : "The plan stays as it was."
    );
    setTarget("project");
    setText(suggestionsLeft("project", notes)[0] ?? "");
    focusHeading();
  };
  const reset = () => {
    dispatch({ type: "reset" });
    setView("screen");
    setTarget("slides");
    setText(suggestionsLeft("slides", [])[0] ?? "");
    setSaid("Started over.");
    focusHeading();
  };

  const numberOn = (part: PartId) =>
    [...notes].reverse().find((note) => note.target === part)?.id;
  const others = target
    ? suggestionsLeft(target, notes).filter((suggestion) => suggestion !== text)
    : [];
  const larger = target ? undefined : largerLeft(notes);

  return (
    <div className="ql-try-page" ref={rootRef} inert={!ready}>
      <div className="ql-try-top">
        <p className="ql-try-name">
          <b>{PRODUCT}</b> Day {TODAY}
        </p>
        <p className="ql-try-tag">Example project. All figures are invented.</p>
        <dl className="ql-try-figures">
          <div>
            <dt>Expected finish</dt>
            <dd>Day {Math.round(agreedFinish)}</dd>
          </div>
          <div>
            <dt>Expected total cost</dt>
            <dd>{money(Math.round(agreedCost / 100) * 100)}</dd>
          </div>
        </dl>
        <div className="ql-try-views" role="group" aria-label="Show">
          <button
            type="button"
            aria-pressed={view === "screen"}
            onClick={() => setView("screen")}
          >
            Screenshot
          </button>
          <button
            type="button"
            aria-pressed={view === "timeline"}
            onClick={() => setView("timeline")}
          >
            Timeline
          </button>
        </div>
      </div>

      <div className="ql-try-body">
        <div className="ql-try-view" data-view={view}>
          <div
            className="ql-try-screen"
            ref={frameRef}
            inert={view !== "screen"}
            role="group"
            aria-label={`Screenshot of ${PRODUCT}. Each button is a part of it you can write about.`}
          >
            <div aria-hidden="true">
              <Desk state={{ ...FINISHED, answered: 400, compact, changes }} />
            </div>
            {PART_IDS.map((part) => {
              const box = boxes[part];
              if (!box) return null;
              const number = numberOn(part);
              return (
                <button
                  key={part}
                  type="button"
                  className="ql-spot"
                  data-spot={part}
                  data-numbered={number ? "" : undefined}
                  aria-pressed={target === part}
                  aria-label={TARGETS[part].label}
                  style={{
                    left: box.x,
                    top: box.y,
                    width: box.w,
                    height: box.h,
                  }}
                  onClick={(event) => pick(part, event.detail === 0)}
                  data-ui-bridge-id={`landing-try-${part}`}
                >
                  <span aria-hidden="true">{number ?? "+"}</span>
                </button>
              );
            })}
          </div>
          <div
            className="ql-try-timeline"
            inert={view !== "timeline"}
            role="img"
            aria-label={`Timeline. Today is day ${TODAY}. Expected finish: day ${next.finish}${proposed ? `, was day ${plan.finish}` : ""}.`}
          >
            <p>{proposed ? "Proposed timeline" : "Timeline"}</p>
            <Timeline
              width={compact ? 580 : 1000}
              row={compact ? 60 : 52}
              label={compact ? 284 : 262}
              font={compact ? 27 : 21}
              day={TODAY}
              today={1}
              finish={finish}
              extras={next.phases.map((phase, i) => ({
                phase,
                share: Math.min(1, Math.max(0, arriving - i)),
              }))}
              days={Math.max(160, Math.ceil(finish) + 14)}
            />
          </div>
        </div>

        <div className="ql-try-panel" ref={panelRef}>
          {proposed?.suggestion?.larger ? (
            <div className="ql-try-reply">
              <h3 tabIndex={-1} ref={headingRef}>
                This is a larger change
              </h3>
              <p className="ql-try-quote">{proposed.text}</p>
              <dl>
                <div>
                  <dt>Expected finish</dt>
                  <dd>
                    Day {next.finish} <small>was day {plan.finish}</small>
                  </dd>
                </div>
                <div>
                  <dt>Expected total cost</dt>
                  <dd>
                    {money(next.cost)} <small>was {money(plan.cost)}</small>
                  </dd>
                </div>
              </dl>
              <div className="ql-try-choice">
                <button
                  type="button"
                  className="ql-btn ql-btn-primary"
                  onClick={() => decide(true)}
                  data-ui-bridge-id="landing-try-agree"
                >
                  Go ahead
                </button>
                <button
                  type="button"
                  className="ql-btn ql-btn-plain"
                  onClick={() => decide(false)}
                  data-ui-bridge-id="landing-try-decline"
                >
                  Keep the plan
                </button>
              </div>
            </div>
          ) : (
            <form
              className="ql-try-form"
              onSubmit={(event) => {
                event.preventDefault();
                send();
              }}
            >
              <h3 tabIndex={-1} ref={headingRef}>
                {target
                  ? TARGETS[target].label
                  : "Click something else on the screenshot."}
              </h3>
              {target ? (
                <>
                  <label htmlFor={fieldId}>What should change?</label>
                  <textarea
                    className="ql-input"
                    id={fieldId}
                    ref={fieldRef}
                    rows={3}
                    maxLength={400}
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        send();
                      }
                    }}
                    data-ui-bridge-id="landing-try-text"
                  />
                  {others.length > 0 ? (
                    <ul className="ql-try-ideas" aria-label="Suggestions">
                      {others.map((suggestion) => (
                        <li key={suggestion}>
                          <button
                            type="button"
                            onClick={(event) => {
                              setText(suggestion);
                              // It leaves the list for the field; so does the focus of someone who came by keyboard.
                              if (event.detail === 0) fieldRef.current?.focus();
                            }}
                          >
                            {suggestion}
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </>
              ) : larger ? (
                <>
                  <p>
                    Or ask for something larger. It changes the timeline and the
                    cost.
                  </p>
                  <div className="ql-try-ideas">
                    <button
                      type="button"
                      onClick={(event) =>
                        pick("project", event.detail === 0, larger)
                      }
                      data-ui-bridge-id="landing-try-larger"
                    >
                      {larger}
                    </button>
                  </div>
                </>
              ) : null}
              <div className="ql-try-send">
                {target ? (
                  <button
                    type="submit"
                    className="ql-btn ql-btn-primary"
                    disabled={!text.trim()}
                    data-ui-bridge-id="landing-try-send"
                  >
                    Send
                  </button>
                ) : null}
                {target === "project" ? null : (
                  <button
                    type="button"
                    className="ql-try-link ql-linklike"
                    onClick={(event) => pick("project", event.detail === 0)}
                    data-ui-bridge-id="landing-try-project"
                  >
                    Write about the whole project
                  </button>
                )}
              </div>
            </form>
          )}
          {notes.length > 0 ? (
            <div className="ql-try-sent">
              <ol aria-label="Notes you sent">
                {[...notes].reverse().map((note) => (
                  <li key={note.id} data-status={note.status}>
                    <span className="ql-try-number" aria-hidden="true">
                      {note.id}
                    </span>
                    <div>
                      <p>
                        <b>{TARGETS[note.target].label}</b> {note.text}
                      </p>
                      <p className="ql-try-status">
                        <Steps note={note} />
                        {statusText(note)}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
              <button
                type="button"
                className="ql-try-link ql-linklike"
                onClick={reset}
                data-ui-bridge-id="landing-try-reset"
              >
                Start over
              </button>
            </div>
          ) : null}
        </div>
      </div>
      <p className="ql-visually-hidden" role="status">
        {said}
      </p>
    </div>
  );
}
