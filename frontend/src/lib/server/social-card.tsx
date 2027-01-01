/**
 * The site's social card — the image link previews show for qontinui.io.
 *
 * One card, served from four file-based metadata routes:
 * `app/{opengraph,twitter}-image.tsx` for the root tree (`/`) and
 * `app/(marketing)/{opengraph,twitter}-image.tsx` for the marketing tree
 * (`/runner`, `/terms`, ...). The marketing tree needs its own pair because
 * its layout declares its own `openGraph` / `twitter` objects, and those
 * replace the inherited ones, cards included.
 *
 * It is the landing page's opening: the statement's first sentence with the
 * logo as its first letter, so a link looks like the page it leads to.
 * Rendered in code with `next/og`, never generated. The logo is drawn from
 * the page's own geometry (`_landing/q-mark.tsx`) because the bitmap
 * `public/media/brand/q-logo.png` is 152×177 and is never scaled up. The
 * colours are the landing page's tokens. The type is Geist, the face the site
 * renders with, read from the `geist` dependency. Satori reads TTF, not the
 * WOFF2 that `next/font` serves.
 *
 * Size. 1200×630 (1.91:1) is the link-preview size Meta recommends
 * (developers.facebook.com/docs/sharing/webmasters/images). X documents
 * `summary_large_image` images as 2:1 and does not say how it fits a 1.91:1
 * one, so nothing load-bearing sits in the 15 px a 2:1 centre crop would cut
 * from the top or the bottom.
 *
 * Cache-busting. Next names each card route `…?<hash>`, where the hash is of
 * the route file's own source, not of this module. A new look — this file,
 * the logo, the fonts, the tokens — would otherwise ship under the old URL,
 * and platforms that cache previews by URL would keep the old card. So each
 * route file carries a `// card-inputs: <digest>` line, and
 * `social-card.test.ts` fails until that digest matches these inputs.
 * Updating the line changes the route file, and with it the card's URL.
 *
 * Server-only: reads files relative to the Next project root. The routes are
 * `force-static`, so `next build` performs the reads once and the card is
 * served as a prerendered asset.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

import {
  Q_RING,
  Q_TAIL,
  Q_TAIL_ROOT,
  Q_TREE,
  Q_TRUNK,
  Q_VIEWBOX,
} from "@/app/_landing/q-mark";
import { tokens } from "@/config/tokens";

export const SOCIAL_CARD_SIZE = { width: 1200, height: 630 } as const;

export const SOCIAL_CARD_CONTENT_TYPE = "image/png";

/** The landing page's colours, which the card is drawn in. */
export const SOCIAL_CARD_COLORS = {
  ...tokens.color.landing,
  ...tokens.color.logo,
};
const c = SOCIAL_CARD_COLORS;

const GEIST_REGULAR =
  "node_modules/geist/dist/fonts/geist-sans/Geist-Regular.ttf";
const GEIST_SEMIBOLD =
  "node_modules/geist/dist/fonts/geist-sans/Geist-SemiBold.ttf";

/**
 * The files the card is drawn from, relative to the Next project root. They
 * feed the `card-inputs` digest the route files carry (see Cache-busting).
 */
export const SOCIAL_CARD_INPUT_FILES = [
  "src/app/_landing/q-mark.tsx",
  GEIST_REGULAR,
  GEIST_SEMIBOLD,
] as const;

/**
 * The statement's first sentence, line by line. The logo is its first letter
 * and stands beside the first three lines. A word in a colour is one the
 * opening colours too.
 */
const LINES: ReadonlyArray<
  ReadonlyArray<string | { word: string; color: string }>
> = [
  ["ontinui", "is", "the", "first"],
  ["fully", "automated", { word: "factory", color: c["violet-ink"] }],
  ["capable", "of", "producing"],
  ["extremely", { word: "complex", color: c["indigo-ink"] }],
  ["applications."],
];

export const SOCIAL_CARD_SENTENCE = `Q${LINES.map((line) => line.map((part) => (typeof part === "string" ? part : part.word)).join(" ")).join(" ")}`;

export const SOCIAL_CARD_ALT = SOCIAL_CARD_SENTENCE;

const TYPE = { size: 76, leading: 83, top: 56 } as const;
const MARGIN = 72;
/** The logo spans three lines of type. Its ring reaches 1 above the bitmap's edge, so its box does too. */
const LOGO = { scale: 1.36, top: -1, height: Q_VIEWBOX.height + 1 } as const;
const GRID = 40;

/**
 * Satori sizes a word by adding up its glyphs measured one at a time, which
 * applies no kerning, but draws the word as one kerned run. A word whose
 * kerning pulls it in is drawn narrower than its box, so the gap after it
 * widens: about 6 px at 42 px after "development". Drawing every glyph as its
 * own span draws exactly what was measured, so the word gaps are even and the
 * text is unkerned.
 */
function evenlySpaced(text: string) {
  return Array.from(text).map((glyph, i) => (
    <span key={i} style={{ whiteSpace: "pre" }}>
      {glyph}
    </span>
  ));
}

/** The logo as a lens on the blueprint: white inside the ring, the circuit tree in it. */
function Logo() {
  const { cx, cy, r, stroke } = Q_RING;
  return (
    <svg
      width={Q_VIEWBOX.width * LOGO.scale}
      height={LOGO.height * LOGO.scale}
      viewBox={`0 ${LOGO.top} ${Q_VIEWBOX.width} ${LOGO.height}`}
    >
      <defs>
        <linearGradient
          id="hue"
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2={Q_VIEWBOX.width}
          y2="0"
        >
          <stop offset="0" stopColor={c.cyan} />
          <stop offset="0.3" stopColor={c.blue} />
          <stop offset="0.58" stopColor={c.indigo} />
          <stop offset="0.78" stopColor={c.violet} />
          <stop offset="1" stopColor={c.magenta} />
        </linearGradient>
        <linearGradient
          id="deep"
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2={Q_VIEWBOX.width}
          y2="0"
        >
          <stop offset="0" stopColor={c.blue} />
          <stop offset="0.45" stopColor={c["blue-deep"]} />
          <stop offset="0.62" stopColor={c["indigo-ink"]} />
          <stop offset="1" stopColor={c.violet} />
        </linearGradient>
      </defs>
      <circle cx={cx} cy={cy} r={r} fill={c.paper} />
      <path d={Q_TAIL} fill="url(#hue)" />
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill="none"
        stroke="url(#hue)"
        strokeWidth={stroke}
      />
      <circle
        cx={cx}
        cy={cy}
        r={64}
        fill="none"
        stroke="url(#deep)"
        strokeWidth={4}
      />
      <path d={Q_TAIL_ROOT} fill="url(#hue)" fillRule="evenodd" />
      {[Q_TRUNK, ...Q_TREE.map((node) => node.path)].map((d) => (
        <path
          key={d}
          d={d}
          fill="none"
          stroke="url(#hue)"
          strokeWidth={d === Q_TRUNK ? 5 : 3.6}
          strokeLinejoin="round"
        />
      ))}
      {Q_TREE.map((node) => (
        <circle
          key={node.id}
          cx={node.x}
          cy={node.y}
          r={node.r - 1.2}
          fill={c.paper}
          stroke="url(#hue)"
          strokeWidth={3.2}
        />
      ))}
    </svg>
  );
}

/** The blueprint the landing page's film stands on. */
function Blueprint() {
  const { width, height } = SOCIAL_CARD_SIZE;
  const lines = (step: number) =>
    [
      ...Array.from(
        { length: Math.ceil(width / step) },
        (_, i) => `M${i * step + 0.5} 0V${height}`
      ),
      ...Array.from(
        { length: Math.ceil(height / step) },
        (_, i) => `M0 ${i * step + 0.5}H${width}`
      ),
    ].join("");
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ position: "absolute", left: 0, top: 0 }}
    >
      <path
        d={lines(GRID)}
        stroke={c.indigo}
        strokeWidth={1}
        strokeOpacity={0.06}
      />
      <path
        d={lines(GRID * 5)}
        stroke={c.indigo}
        strokeWidth={1}
        strokeOpacity={0.12}
      />
    </svg>
  );
}

export async function renderSocialCard(): Promise<ImageResponse> {
  const read = (file: string) => readFile(join(process.cwd(), file));
  const [regular, semibold] = await Promise.all([
    read(GEIST_REGULAR),
    read(GEIST_SEMIBOLD),
  ]);

  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        backgroundColor: c.night,
        fontFamily: "Geist",
        color: c.ink,
      }}
    >
      <Blueprint />
      <div
        style={{
          position: "absolute",
          left: MARGIN,
          top: TYPE.top + 6,
          display: "flex",
        }}
      >
        <Logo />
      </div>
      {LINES.map((line, i) => (
        <div
          key={i}
          style={{
            position: "absolute",
            left: i < 3 ? MARGIN + Q_VIEWBOX.width * LOGO.scale + 8 : MARGIN,
            top: TYPE.top + i * TYPE.leading,
            display: "flex",
            columnGap: "0.21em",
            fontSize: TYPE.size,
            fontWeight: 600,
            lineHeight: 1.075,
            letterSpacing: "-0.038em",
          }}
        >
          {line.map((part) => {
            const { word, color } =
              typeof part === "string" ? { word: part, color: c.ink } : part;
            return (
              <div key={word} style={{ display: "flex", color }}>
                {evenlySpaced(word)}
              </div>
            );
          })}
        </div>
      ))}
      <div
        style={{
          position: "absolute",
          left: MARGIN,
          right: MARGIN,
          bottom: 48,
          display: "flex",
          justifyContent: "space-between",
          fontSize: 30,
          color: c["ink-secondary"],
        }}
      >
        <div style={{ display: "flex", fontWeight: 600, color: c.ink }}>
          {evenlySpaced("qontinui.io")}
        </div>
        <div style={{ display: "flex" }}>
          {evenlySpaced("Daily updates and live product demos")}
        </div>
      </div>
    </div>,
    {
      ...SOCIAL_CARD_SIZE,
      fonts: [
        { name: "Geist", data: regular, weight: 400, style: "normal" },
        { name: "Geist", data: semibold, weight: 600, style: "normal" },
      ],
    }
  );
}
