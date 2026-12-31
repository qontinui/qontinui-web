"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { QLens, QMark, Q_RING, Q_VIEWBOX, hueAt } from "../q-mark";
import { STATEMENT, wordsOf, type Word } from "../statement";
import {
  isWritten,
  planSweeps,
  sweepAt,
  type MeasuredWord,
  type SweepPlan,
} from "./lens-path";
import "./opening.css";

/**
 * The opening: the statement is the first screen. Its first sentence is the headline, with the Q
 * itself as the first letter; the other three stand under it as one text.
 *
 * The logo draws itself, then lifts off as a magnifying glass and writes the statement line by line, a
 * little faster than people read (`lens-path.ts`). Then it flies back to its place and is the logo again,
 * for good. It never reacts to the pointer: a visitor who could move it did not know what to do with it or
 * how to get rid of it (operator, 2026-12-26). Any scroll, key or press shows the whole text at once.
 * Until a word is written, a faint trace of it keeps its place. With reduced motion, or without script,
 * the words are simply there.
 *
 * The page holds the words twice for the eye. The real layer is the text everyone reads, in the
 * server's HTML and selectable. The twin layer (client only, gone once the text is written) is the same
 * text in the logo's colours on the blueprint; only the part under the glass shows, enlarged. Both are
 * made of single words, at which a screen reader can stop one by one, so it gets each sentence once more,
 * in one piece (`ql-spoken`).
 */

const SENTENCES = STATEMENT.map((sentence) => ({
  text: sentence.text,
  words: wordsOf(sentence),
}));
/** Inner radius of the ring, in the mark's own units: the glass. */
const GLASS_UNITS = Q_RING.r - Q_RING.stroke / 2;
const MAGNIFY = 1.22;
/** Radius of the glass, in the size of the letters under it, and the least it may be in pixels. */
const GLASS_ON_HEADLINE = 0.86;
const GLASS_ON_TEXT = 1.9;
const SMALLEST_GLASS = 30;
/** Seconds from the letter's place to the first word. */
const LIFT = 0.6;
/** Seconds for the way back; what is left of it then is under a pixel. */
const HOME = 1.1;
/** A word fainter than this is still a trace; above it the stylesheet shows the words by itself (`ql-ink-alone`). */
const TRACE = 0.2;

function Words({ words }: { words: readonly Word[] }) {
  return words.map(({ text, accent }, i) => (
    <Fragment key={i}>
      <span className="ql-w" data-accent={accent || undefined}>
        {text}
      </span>
      {i < words.length - 1 ? " " : null}
    </Fragment>
  ));
}

function Sentence({
  text,
  words,
  twin,
}: {
  text: string;
  words: readonly Word[];
  twin: boolean;
}) {
  if (twin) return <Words words={words} />;
  return (
    <>
      <span aria-hidden="true">
        <Words words={words} />
      </span>
      <span className="ql-visually-hidden ql-spoken">{text}</span>
    </>
  );
}

/** Both layers have the same two blocks with the same words: only the first copy is headline and paragraphs. */
function Statement({ twin = false }: { twin?: boolean }) {
  const Paragraph = twin ? "span" : "p";
  const [first, ...others] = SENTENCES;
  const headline = (
    <>
      <span className="ql-home" aria-hidden="true">
        {twin ? null : <QMark id="ql-home-gradient" />}
      </span>
      {first ? <Sentence {...first} twin={twin} /> : null}
    </>
  );
  return (
    <>
      {twin ? (
        <div className="ql-headline">{headline}</div>
      ) : (
        <h1
          className="ql-headline"
          id="ql-hero-title"
          data-ui-bridge-id="landing-hero-title"
        >
          {headline}
        </h1>
      )}{" "}
      <div className="ql-rest">
        {others.map((sentence, i) => (
          <Fragment key={sentence.text}>
            {i > 0 ? " " : null}
            <Paragraph>
              <Sentence {...sentence} twin={twin} />
            </Paragraph>
          </Fragment>
        ))}
      </div>
    </>
  );
}

interface Spot {
  x: number;
  y: number;
  glass: number;
}
interface Layout {
  words: (MeasuredWord & { el: HTMLElement })[];
  plan: SweepPlan;
  /** Where the Q stands as the first letter, and the size of its glass there. */
  home: Spot;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (t: number) => t * t * (3 - 2 * t);
const blend = (from: Spot, to: Spot, share: number): Spot => ({
  x: from.x + (to.x - from.x) * share,
  y: from.y + (to.y - from.y) * share,
  glass: from.glass + (to.glass - from.glass) * share,
});

export function Opening({ next }: { next: ReactNode }) {
  const openingRef = useRef<HTMLElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const twinRef = useRef<HTMLDivElement>(null);
  const planeRef = useRef<HTMLDivElement>(null);
  const twinTextRef = useRef<HTMLDivElement>(null);
  const lensRef = useRef<HTMLDivElement>(null);
  /** Whether the glass is on the page: only from the first script until it is home again. */
  const [writing, setWriting] = useState(false);

  useEffect(() => {
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const word = textRef.current?.querySelector(".ql-w");
    const shown = word
      ? parseFloat(getComputedStyle(word).opacity) > TRACE
      : true;
    if (calm || window.scrollY > 4 || shown) {
      if (openingRef.current) openingRef.current.dataset.phase = "read";
    } else {
      setWriting(true);
    }
  }, []);

  useEffect(() => {
    if (!writing) return;
    const opening = openingRef.current;
    const text = textRef.current;
    const twin = twinRef.current;
    const plane = planeRef.current;
    const twinText = twinTextRef.current;
    const lens = lensRef.current;
    const home = text?.querySelector<HTMLElement>(".ql-home");
    if (!opening || !text || !twin || !plane || !twinText || !lens || !home)
      return;

    let layout: Layout | null = null;
    let started: number | null = null;
    /** Set once the text is written: when the way home began, and from where. */
    let leaving: { since: number; from: Spot } | null = null;
    let at: Spot | null = null;
    let frame = 0;

    const measure = () => {
      const base = opening.getBoundingClientRect();
      const placed = (el: Element) => {
        const { left, top, width, height } = el.getBoundingClientRect();
        return { left: left - base.left, top: top - base.top, width, height };
      };
      // The twin's blocks stand exactly where the real ones do, so every line breaks at the same word.
      const words = [...text.children].flatMap((block, i) => {
        const box = placed(block);
        const copy = twinText.children[i];
        if (copy instanceof HTMLElement) {
          Object.assign(copy.style, {
            left: `${box.left}px`,
            top: `${box.top}px`,
            width: `${box.width}px`,
          });
        }
        const letter = parseFloat(getComputedStyle(block).fontSize);
        const glass = Math.max(
          SMALLEST_GLASS,
          letter * (i === 0 ? GLASS_ON_HEADLINE : GLASS_ON_TEXT)
        );
        return [...block.querySelectorAll<HTMLElement>(".ql-w")].map((el) => {
          const { left, top, width, height } = placed(el);
          return {
            el,
            left,
            width,
            y: top + height / 2,
            letters: (el.textContent ?? "").length + 1,
            glass,
          };
        });
      });
      const across = placed(text.children[0] ?? text);
      twinText.querySelectorAll<HTMLElement>(".ql-w").forEach((copy, i) => {
        const word = words[i];
        if (!word) return;
        const hue = hueAt(
          (word.left + word.width / 2 - across.left) / across.width
        );
        copy.style.setProperty("--c", hue);
        word.el.style.setProperty("--c", hue);
      });
      const spot = placed(home);
      const scale = spot.width / Q_VIEWBOX.width;
      layout = {
        words,
        plan: planSweeps(words),
        home: {
          x: spot.left + Q_RING.cx * scale,
          y: spot.top + Q_RING.cy * scale,
          glass: GLASS_UNITS * scale,
        },
      };
      // The lens is laid out at the letter's size and scaled from there.
      lens.style.width = `${spot.width}px`;
      lens.style.height = `${spot.height}px`;
      lens.style.transformOrigin = `${Q_RING.cx * scale}px ${Q_RING.cy * scale}px`;
    };

    const paint = ({ x, y, glass }: Spot, { home: place }: Layout) => {
      const zoom = glass / place.glass;
      const rim = (2 * place.glass * zoom) / GLASS_UNITS;
      twin.style.clipPath = `circle(${glass + rim}px at ${x}px ${y}px)`;
      plane.style.transformOrigin = `${x}px ${y}px`;
      plane.style.transform = `scale(${MAGNIFY})`;
      const scale = place.glass / GLASS_UNITS;
      lens.style.transform = `translate3d(${x - Q_RING.cx * scale}px, ${y - Q_RING.cy * scale}px, 0) scale(${zoom})`;
      lens.style.visibility = twin.style.visibility = "visible";
      home.toggleAttribute("data-away", true);
    };

    const tick = (now: number) => {
      frame = 0;
      if (!layout) return;
      if (leaving) {
        const share = clamp01((now - leaving.since) / 1000 / HOME);
        if (share >= 1) {
          home.toggleAttribute("data-away", false);
          setWriting(false);
          return;
        }
        paint(blend(leaving.from, layout.home, smooth(share)), layout);
      } else {
        started ??= now;
        const seconds = (now - started) / 1000;
        const state = sweepAt(layout.plan, seconds - LIFT);
        at = blend(layout.home, state, smooth(clamp01(seconds / LIFT)));
        layout.words.forEach(({ el, left, width }, i) => {
          if (isWritten(state, layout?.plan.lines[i] ?? 0, left + width / 2))
            el.setAttribute("data-ink", "");
        });
        paint(at, layout);
        if (seconds - LIFT >= layout.plan.total) finish(now);
      }
      frame = requestAnimationFrame(tick);
    };
    /** The whole text is there, and the glass goes home from wherever it is. */
    const finish = (since: number) => {
      if (leaving) return;
      opening.dataset.phase = "read";
      if (at) leaving = { since, from: at };
      else setWriting(false);
    };
    const skip = () => finish(performance.now());
    const onScroll = () => {
      if (window.scrollY > 4) skip();
    };

    measure();
    opening.dataset.phase = "arriving";
    let gone = false;
    // It waits for the logo to have drawn itself.
    void Promise.allSettled(
      (home.getAnimations?.({ subtree: true }) ?? []).map(
        ({ finished }) => finished
      )
    ).then(() => {
      if (!gone) frame = requestAnimationFrame(tick);
    });
    const observer = new ResizeObserver(measure);
    observer.observe(opening);
    void document.fonts?.ready.then(() => {
      if (!gone) measure();
    });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("keydown", skip);
    window.addEventListener("pointerdown", skip);
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("keydown", skip);
      window.removeEventListener("pointerdown", skip);
    };
  }, [writing]);

  return (
    <section
      className="ql-opening"
      ref={openingRef}
      aria-labelledby="ql-hero-title"
      data-phase="quiet"
    >
      <div className="ql-opening-real">
        <div className="ql-statement" ref={textRef}>
          <Statement />
        </div>
        <div className="ql-opening-foot">{next}</div>
      </div>
      {writing ? (
        <>
          <div className="ql-twin" ref={twinRef} aria-hidden="true">
            <div className="ql-twin-plane" ref={planeRef}>
              <div className="ql-twin-grid ql-blueprint" />
              <div className="ql-statement" ref={twinTextRef}>
                <Statement twin />
              </div>
            </div>
          </div>
          <div className="ql-lens" ref={lensRef} aria-hidden="true">
            <QLens id="ql-lens-gradient" />
          </div>
        </>
      ) : null}
    </section>
  );
}
