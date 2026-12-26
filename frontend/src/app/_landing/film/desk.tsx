import type { CSSProperties } from "react";

import {
  ANSWER,
  ANSWER_IN_SHORT,
  DESK_PROJECTS,
  PEOPLE,
  PRODUCT,
  QUESTION,
  SLIDES,
  SOURCES,
} from "./project";
import "./desk.css";

/**
 * "Halvorn Desk", the example product, as it stands on day 14: usable, not finished. One drawing for
 * the film and for the live screen below it, sized in `em` so either can scale it. `data-part` names
 * the things a customer can point at.
 */

/** What a note on the screen can change about it; the live screen on the page uses all of them. */
export type DeskChange =
  | "layout"
  | "short"
  | "years"
  | "documents"
  | "finished"
  | "faces"
  | "summary"
  | "report"
  | "colour";

export interface DeskState {
  /** Before anyone is in: the product's front door, which is all there is on the first day. */
  signIn?: boolean;
  /** How much of the question stands in the input, before it is sent. */
  typed?: string;
  asked?: boolean;
  /** Characters of the answer written so far. */
  answered?: number;
  sources?: number;
  /** 0 to 1 per slide as it is made. */
  slides?: readonly number[];
  /** Opacity of the conversation and the slides, for opening the app on a fresh page. */
  content?: number;
  pressed?: boolean;
  compact?: boolean;
  caret?: boolean;
  changes?: ReadonlySet<DeskChange>;
}

const NOTHING: ReadonlySet<DeskChange> = new Set();

export const FINISHED: DeskState = {
  asked: true,
  answered: ANSWER.length,
  sources: 1,
  slides: [1, 1, 1],
};

const appear = (share: number): CSSProperties => ({
  opacity: share,
  transform: `translateY(${(1 - share) * 0.6}em)`,
});

function Brand() {
  return (
    <div className="desk-brand">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M4 3 H8.5 V10 H15.5 V3 H20 V21 H15.5 V14 H8.5 V21 H4 Z" />
      </svg>
      {PRODUCT}
    </div>
  );
}

function SlideArt({ n }: { n: number }) {
  return (
    <svg viewBox="0 0 160 90" aria-hidden="true" focusable="false">
      {n === 0 ? (
        <>
          {[62, 54, 47, 39, 33, 27, 22, 16, 12].map((h, i) => (
            <rect
              key={i}
              className="s-soft"
              x={14 + i * 7.4}
              y={78 - h}
              width={5}
              height={h}
              rx={1}
            />
          ))}
          <path className="s-line" d="M86 46 H98 M94 41 L99 46 L94 51" />
          {[58, 43, 30, 18].map((h, i) => (
            <rect
              key={i}
              className="s-solid"
              x={108 + i * 11}
              y={78 - h}
              width={8}
              height={h}
              rx={1}
            />
          ))}
        </>
      ) : null}
      {n === 1 ? (
        <>
          {[0, 1, 2, 3, 4].map((d) => (
            <rect
              key={d}
              className={d === 1 ? "s-solid" : "s-soft"}
              x={14 + d * 27}
              y={34}
              width={23}
              height={34}
              rx={2}
            />
          ))}
          <path className="s-paper" d="M47 51 L51.5 55.5 L59 46" />
          <path className="s-line" d="M14 24 H76" />
        </>
      ) : null}
      {n === 2 ? (
        <>
          <path
            className="s-soft-line"
            d="M14 76 H146 M14 56 H146 M14 36 H146"
          />
          <path
            className="s-line s-bold"
            d="M14 70 L44 66 L70 58 L96 46 L122 30 L146 20"
          />
          <circle className="s-solid" cx={146} cy={20} r={4.5} />
        </>
      ) : null}
    </svg>
  );
}

export function Desk({
  state,
  className = "",
  style,
}: {
  state: DeskState;
  className?: string;
  style?: CSSProperties;
}) {
  const {
    signIn,
    typed = "",
    asked,
    answered = 0,
    sources = 0,
    slides = [0, 0, 0],
    content = 1,
    pressed,
    compact,
    caret,
    changes = NOTHING,
  } = state;
  const answer = changes.has("short") ? ANSWER_IN_SHORT : ANSWER;
  if (signIn) {
    return (
      <div className="desk desk-door" style={style}>
        <div>
          <Brand />
          <span className="desk-field">{PEOPLE[0]}</span>
          <span className="desk-make">Sign in</span>
        </div>
      </div>
    );
  }
  return (
    <div
      className={`desk ${compact ? "desk-compact" : ""} ${className}`}
      style={style}
      data-house={changes.has("layout") || undefined}
      data-colour={changes.has("colour") || undefined}
    >
      <div className="desk-nav">
        <Brand />
        <div className="desk-search" data-part="search">
          {changes.has("documents")
            ? "Search projects and documents"
            : "Search your projects"}
        </div>
        <div className="desk-projects" data-part="projects">
          {DESK_PROJECTS.map((name, i) => (
            <span
              key={name}
              className={
                i === 0
                  ? "desk-on"
                  : changes.has("finished") && i > 1
                    ? "desk-past"
                    : undefined
              }
            >
              {name}
            </span>
          ))}
        </div>
        <div className="desk-later" data-part="reports">
          Reports{" "}
          <small>
            {changes.has("report") ? "monthly one first" : "not finished yet"}
          </small>
        </div>
      </div>
      <div className="desk-main">
        <div className="desk-head">
          <b>{DESK_PROJECTS[0]}</b>
          {changes.has("faces") ? (
            <span className="desk-faces" data-part="access">
              <i>AB</i>
              <i>JR</i>
              <i>MT</i>
              <i>+9</i>
            </span>
          ) : (
            <span data-part="access">12 people can see this project</span>
          )}
        </div>
        <div className="desk-chat" style={{ opacity: content }}>
          {asked ? <div className="desk-question">{QUESTION}</div> : null}
          {answered > 0 ? (
            <div className="desk-answer">
              <p data-part="answer">
                {answer.slice(0, answered)}
                {/* The rest holds its place so the lines never re-wrap while it is being written. */}
                <span className="desk-unwritten">{answer.slice(answered)}</span>
              </p>
              <div
                className="desk-sources"
                data-part="sources"
                style={appear(sources)}
              >
                {SOURCES.map((source, i) => (
                  <span key={source}>
                    {source}
                    {changes.has("years") ? <em> {[2025, 2026][i]}</em> : null}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        <div className="desk-ask">
          <span className={typed ? "desk-typed" : undefined}>
            {typed || "Ask about this project"}
            {caret ? <i className="desk-caret" /> : null}
          </span>
          {changes.has("summary") ? (
            <span className="desk-make desk-make-plain">Sum up</span>
          ) : null}
          <span
            className={`desk-make ${pressed ? "desk-pressed" : ""}`}
            data-part="make"
          >
            Make slides
          </span>
        </div>
      </div>
      <div className="desk-slides" data-part="slides">
        <span className="desk-slides-title">Slides</span>
        {SLIDES.map((title, i) => {
          const share = slides[i] ?? 0;
          return (
            <div className="desk-slide" key={title}>
              <div
                className="desk-slide-page"
                style={{
                  opacity: Math.min(1, share * 2) * content,
                  transform: `scale(${0.86 + share * 0.14})`,
                }}
              >
                <b>{title}</b>
                <SlideArt n={i} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
