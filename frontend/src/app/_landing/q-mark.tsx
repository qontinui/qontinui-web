import type { CSSProperties } from "react";

/**
 * The Q logo (`public/media/brand/q-logo.png`, 152 by 177) redrawn as geometry, for the places that
 * need it larger than the bitmap, sharp at any size, or in parts: the header, the opening and its
 * lens, the film, the link-preview picture. Coordinates are the bitmap's own pixels.
 */

export const Q_VIEWBOX = { width: 152, height: 177 } as const;
export const Q_RING = { cx: 76, cy: 74, r: 68.5, stroke: 13 } as const;
/** The ring as a path that starts and ends where the tail leaves it, so it can be drawn from there. */
export const Q_RING_PATH =
  "M108.16 134.48 A68.5 68.5 0 1 1 43.84 13.52 A68.5 68.5 0 1 1 108.16 134.48";
/* The mark's own rings run three degrees past their start: where two ends only meet, a hairline shows. */
const Q_RING_CLOSED_PATH = `${Q_RING_PATH} A68.5 68.5 0 0 1 104.95 136.08`;
const Q_RING_DEEP_PATH =
  "M106.05 130.51 A64 64 0 1 1 45.95 17.49 A64 64 0 1 1 106.05 130.51 A64 64 0 0 1 103.05 132";
/** The tail as it leaves the ring at the lower right, its end cut square to the band. */
export const Q_TAIL =
  "M72 146 L104 176.5 L129 176.5 L135.5 169.5 L135.5 162 L108 139 Z";
/** Inside the ring the tail meets the trunk; only the whole mark draws this part, not the lens. */
export const Q_TAIL_ROOT =
  "M75 121 L84.5 121 L136 162 L104 176.5 L75 148 Z M81 128 L81 141 L106.5 167.5 L121 167.5 L121.5 163.5 Z";

export interface TreeNode {
  id: string;
  x: number;
  y: number;
  r: number;
  /** The branch that carries this node, from the trunk outward. */
  path: string;
  /** Where along the logo's left-to-right gradient the node sits, 0 to 1. */
  hue: number;
}

export const Q_TRUNK = "M75.5 147 L75.5 55";

/** The thirteen nodes of the circuit tree, ordered from the trunk's foot upward. */
export const Q_TREE: readonly TreeNode[] = [
  {
    id: "m",
    x: 25,
    y: 88,
    r: 5,
    path: "M75.5 117 L56 100.5 L37 100.5 L28.5 92",
    hue: 0.1,
  },
  {
    id: "j",
    x: 115,
    y: 99.5,
    r: 7,
    path: "M75.5 115 L96 97.5 L108 97.5",
    hue: 0.78,
  },
  { id: "l", x: 38, y: 83.5, r: 5.5, path: "M56 100.5 L42 87.5", hue: 0.2 },
  {
    id: "i",
    x: 127.5,
    y: 85,
    r: 5.5,
    path: "M96 97.5 L106 85 L121.5 85",
    hue: 0.88,
  },
  {
    id: "k",
    x: 28.5,
    y: 66.5,
    r: 7,
    path: "M75.5 111 L69 104 L69 95 L58.5 86.5 L44.5 68.5 L35.5 68.5",
    hue: 0.12,
  },
  { id: "h", x: 124, y: 64, r: 7, path: "M106 85 L105 80 L118.5 68", hue: 0.9 },
  {
    id: "g",
    x: 114,
    y: 42.5,
    r: 7,
    path: "M75.5 108 L81 98 L91.5 88 L91.5 78 L100.5 70 L100.5 56 L109 47.5",
    hue: 0.8,
  },
  {
    id: "f",
    x: 91.5,
    y: 55.5,
    r: 6,
    path: "M75.5 84 L81.5 78 L81.5 66 L87.5 60",
    hue: 0.6,
  },
  {
    id: "c",
    x: 34.5,
    y: 42.5,
    r: 7,
    path: "M75.5 87 L65 77 L65 72.5 L39.5 47.5",
    hue: 0.16,
  },
  {
    id: "b",
    x: 51.5,
    y: 36,
    r: 5,
    path: "M65 72.5 L65 47 L55.5 39.5",
    hue: 0.3,
  },
  { id: "e", x: 76.5, y: 51.5, r: 4, path: "M75.5 84 L75.5 55.5", hue: 0.5 },
  {
    id: "a",
    x: 74.5,
    y: 23.5,
    r: 6.5,
    path: "M65 47 L74.5 39 L74.5 30",
    hue: 0.46,
  },
  { id: "d", x: 91.5, y: 35, r: 5, path: "M76.5 48 L88 38.5", hue: 0.62 },
];

/** The logo's gradient as SVG stops. Give each use its own `id`: two SVGs on a page share ids. */
export function QGradient({
  id,
  vertical = false,
}: {
  id: string;
  vertical?: boolean;
}) {
  return (
    <linearGradient
      id={id}
      x1="0"
      y1="0"
      x2={vertical ? "0" : "1"}
      y2={vertical ? "1" : "0"}
    >
      <stop offset="0" stopColor="var(--ql-cyan)" />
      <stop offset="0.3" stopColor="var(--ql-blue)" />
      <stop offset="0.58" stopColor="var(--ql-indigo)" />
      <stop offset="0.78" stopColor="var(--ql-violet)" />
      <stop offset="1" stopColor="var(--ql-magenta)" />
    </linearGradient>
  );
}

/** The colour at `t` (0 to 1) along the logo's gradient, as a CSS value. */
export function hueAt(t: number): string {
  const stops: ReadonlyArray<[number, string]> = [
    [0, "var(--ql-cyan)"],
    [0.3, "var(--ql-blue)"],
    [0.58, "var(--ql-indigo)"],
    [0.78, "var(--ql-violet)"],
    [1, "var(--ql-magenta)"],
  ];
  const clamped = Math.min(1, Math.max(0, t));
  for (let i = 1; i < stops.length; i += 1) {
    const from = stops[i - 1];
    const to = stops[i];
    if (!from || !to || clamped > to[0]) continue;
    const share = Math.round((100 * (clamped - from[0])) / (to[0] - from[0]));
    if (share <= 0) return from[1];
    if (share >= 100) return to[1];
    return `color-mix(in oklab, ${to[1]} ${share}%, ${from[1]})`;
  }
  return "var(--ql-magenta)";
}

/** The darker inner band of the logo's ring: the same hues, one step deeper. */
function QDeepGradient({ id }: { id: string }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stopColor="var(--ql-blue)" />
      <stop offset="0.45" stopColor="var(--ql-blue-deep)" />
      <stop offset="0.62" stopColor="var(--ql-indigo-ink)" />
      <stop offset="1" stopColor="var(--ql-violet)" />
    </linearGradient>
  );
}

const VIEWBOX = `0 0 ${Q_VIEWBOX.width} ${Q_VIEWBOX.height}`;

/** Ring and tail only: the Q as a lens. `id` keeps its gradients unique on the page. */
export function QLens({ id, className }: { id: string; className?: string }) {
  return (
    <svg
      className={className}
      viewBox={VIEWBOX}
      overflow="visible"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <QGradient id={id} />
        <QDeepGradient id={`${id}-deep`} />
      </defs>
      <path d={Q_TAIL} fill={`url(#${id})`} />
      <circle
        cx={Q_RING.cx}
        cy={Q_RING.cy}
        r={Q_RING.r}
        fill="none"
        stroke={`url(#${id})`}
        strokeWidth={Q_RING.stroke}
      />
      <circle
        cx={Q_RING.cx}
        cy={Q_RING.cy}
        r={64}
        fill="none"
        stroke={`url(#${id}-deep)`}
        strokeWidth={4}
      />
    </svg>
  );
}

/**
 * The whole mark: ring, tail, trunk, thirteen branches and their nodes. Every part carries
 * `pathLength={1}` and an order in `--i`, so a stylesheet can draw it on (`opening.css`) or show it
 * as an outline.
 */
export function QMark({ id, className }: { id: string; className?: string }) {
  return (
    <svg
      className={className}
      viewBox={VIEWBOX}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <QGradient id={id} />
        <QDeepGradient id={`${id}-deep`} />
      </defs>
      <path
        className="q-ring"
        d={Q_RING_CLOSED_PATH}
        pathLength={1}
        stroke={`url(#${id})`}
        strokeWidth={Q_RING.stroke}
      />
      <path
        className="q-ring"
        d={Q_RING_DEEP_PATH}
        pathLength={1}
        stroke={`url(#${id}-deep)`}
        strokeWidth={4}
      />
      <g className="q-tail" fill={`url(#${id})`}>
        <path d={Q_TAIL} />
        <path d={Q_TAIL_ROOT} fillRule="evenodd" />
      </g>
      <path className="q-branch q-trunk" pathLength={1} d={Q_TRUNK} />
      {Q_TREE.map((node, i) => (
        <g
          key={node.id}
          style={{ "--c": hueAt(node.hue), "--i": i } as CSSProperties}
        >
          <path className="q-branch" pathLength={1} d={node.path} />
          <circle className="q-node" cx={node.x} cy={node.y} r={node.r - 1.2} />
        </g>
      ))}
    </svg>
  );
}
