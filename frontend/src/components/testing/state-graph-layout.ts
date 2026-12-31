import dagre from "dagre";

export interface Point {
  x: number;
  y: number;
}

/** A state. `x` and `y` are its left upper corner. */
export interface PlacedState extends Point {
  name: string;
  height: number;
}

export interface Way {
  from: string;
  to: string;
  text: string;
}

/** An arrow: the points it goes through, and the middle of its text. */
export type PlacedWay<W extends Way> = W & { points: Point[]; label: Point };

export interface StateGraphLayout<W extends Way> {
  states: PlacedState[];
  ways: PlacedWay<W>[];
  /** What everything together needs, arrows and texts included. */
  width: number;
  height: number;
}

/** The size of a state. A long name breaks, and makes its state higher. */
export const STATE_WIDTH = 160;
const CHARACTERS_IN_A_LINE = 16;
const heightOf = (name: string) =>
  24 + 24 * Math.ceil(name.length / CHARACTERS_IN_A_LINE);

const TEXT_HEIGHT = 20;
const widthOfText = (text: string) => 12 + 7 * text.length;

type Direction = "LR" | "TB";

/**
 * Places the states one after another in one direction. dagre keeps a place
 * free for each arrow and its text, so an arrow goes round the states that lie
 * between its two ends.
 */
function place<W extends Way>(
  names: string[],
  ways: W[],
  direction: Direction
): StateGraphLayout<W> {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: direction, nodesep: 32, edgesep: 24, ranksep: 40 });
  // By number: a name can hold any character.
  const idOf = new Map(names.map((name, index) => [name, `${index}`]));
  const ends = ({ from, to }: Way) => [idOf.get(from)!, idOf.get(to)!] as const;
  for (const [name, id] of idOf)
    graph.setNode(id, { width: STATE_WIDTH, height: heightOf(name) });
  for (const way of ways)
    graph.setEdge(...ends(way), {
      width: widthOfText(way.text),
      height: TEXT_HEIGHT,
      labelpos: "c",
    });
  dagre.layout(graph);

  const states = names.map((name) => {
    const { x, y, height } = graph.node(idOf.get(name)!);
    return { name, x: x - STATE_WIDTH / 2, y: y - height / 2, height };
  });
  const placed = ways.map((way) => {
    const { points, x, y } = graph.edge(...ends(way));
    return {
      ...way,
      points:
        way.from === way.to ? points : passRows(points, way, states, direction),
      label: { x: x!, y: y! },
    };
  });
  return fromOrigin(states, placed);
}

/**
 * dagre leads an arrow through the middle of each row of states, and slantwise
 * from there, which can cut the corner of a high state. This leads it straight
 * past the whole row first. It begins and ends at the sides that face each
 * other, where dagre may end it above or below a state.
 */
function passRows(
  points: Point[],
  { from, to }: Way,
  states: PlacedState[],
  direction: Direction
): Point[] {
  const along = direction === "TB" ? "y" : "x";
  const extents = states.map(({ name, x, y, height }) => {
    const start = { x, y }[along];
    const end = start + (direction === "TB" ? height : STATE_WIDTH);
    return { name, start, end };
  });
  const isForward = points.at(-1)![along] > points[0]![along];
  const sideOf = (state: string, isAhead: boolean) => {
    const { start, end } = extents.find(({ name }) => name === state)!;
    return isAhead === isForward ? end : start;
  };

  const led = points.flatMap((point, index) => {
    // The states of a row have one middle, so the largest spans all of them.
    const [row] = extents
      .filter(
        ({ start, end }) => start - 1 <= point[along] && point[along] <= end + 1
      )
      .sort((a, b) => b.end - b.start - (a.end - a.start));
    if (!row) return [point];
    const sides = [row.start, row.end].map((side) => ({
      ...point,
      [along]: side,
    }));
    const [into, outOf] = isForward ? sides : sides.reverse();
    if (index === 0) return [{ ...point, [along]: sideOf(from, true) }, outOf!];
    if (index === points.length - 1)
      return [into!, { ...point, [along]: sideOf(to, false) }];
    return [into!, outOf!];
  });
  // Two points in one place would leave the arrowhead without a direction.
  return led.filter(({ x, y }, index) => {
    const before = led[index - 1];
    return !before || Math.hypot(x - before.x, y - before.y) > 1;
  });
}

/** Moves everything so that it begins at 0, and measures it. */
function fromOrigin<W extends Way>(
  states: PlacedState[],
  ways: PlacedWay<W>[]
): StateGraphLayout<W> {
  const corners = [
    ...states.flatMap(({ x, y, height }) => [
      { x, y },
      { x: x + STATE_WIDTH, y: y + height },
    ]),
    ...ways.flatMap(({ points, label, text }) => [
      ...points,
      {
        x: label.x - widthOfText(text) / 2,
        y: label.y - TEXT_HEIGHT / 2,
      },
      {
        x: label.x + widthOfText(text) / 2,
        y: label.y + TEXT_HEIGHT / 2,
      },
    ]),
  ];
  const xs = corners.map(({ x }) => x);
  const ys = corners.map(({ y }) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const move = <P extends Point>(point: P): P => ({
    ...point,
    x: point.x - left,
    y: point.y - top,
  });
  return {
    states: states.map(move),
    ways: ways.map((way) => ({
      ...way,
      points: way.points.map(move),
      label: move(way.label),
    })),
    width: Math.max(...xs) - left,
    height: Math.max(...ys) - top,
  };
}

/** How large the graph can be drawn in this space, and never enlarged. */
export const scaleIn = (
  graph: { width: number; height: number },
  space: { width: number; height: number }
) => Math.min(1, space.width / graph.width, space.height / graph.height);

/** The states in both directions. Neither depends on the space they get. */
export function layOutStates<W extends Way>(names: string[], ways: W[]) {
  return {
    across: place(names, ways, "LR"),
    down: place(names, ways, "TB"),
  };
}

/**
 * The direction that can be drawn larger in the space. When both are equally
 * large, it is the lower one.
 */
export function inSpace<W extends Way>(
  { across, down }: ReturnType<typeof layOutStates<W>>,
  space: { width: number; height: number }
): StateGraphLayout<W> {
  const difference = scaleIn(across, space) - scaleIn(down, space);
  if (difference !== 0) return difference > 0 ? across : down;
  return across.height <= down.height ? across : down;
}

/**
 * So many pixels before and after a corner the line begins and ends to round
 * it. More of them would lead it into the state that it goes round.
 */
const ROUNDING = 8;

/** The line through the points, with its corners rounded. */
export function linePath(points: Point[]): string {
  const [first, ...rest] = points;
  const last = rest.at(-1);
  if (!first || !last) return "";
  const near = (corner: Point, other: Point) => {
    const length = Math.hypot(other.x - corner.x, other.y - corner.y);
    const share = Math.min(ROUNDING / length, 1 / 2);
    return `${corner.x + (other.x - corner.x) * share} ${corner.y + (other.y - corner.y) * share}`;
  };
  const corners = rest.slice(0, -1).map((corner, index) => {
    const before = points[index]!;
    const next = rest[index + 1]!;
    return `L ${near(corner, before)} Q ${corner.x} ${corner.y} ${near(corner, next)}`;
  });
  return [`M ${first.x} ${first.y}`, ...corners, `L ${last.x} ${last.y}`].join(
    " "
  );
}
