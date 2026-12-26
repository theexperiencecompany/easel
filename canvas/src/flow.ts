export type Link = { from: string; to: string; label?: string };
export type Point = { x: number; y: number };
/** An arrow as the corners it turns at. The label sits on `at`, with `room` for it. */
/** `unit` is how big its line, head and label are. */
export type Arrow = { points: Point[]; unit: number; label?: { text: string; at: Point; room: number } };
type Size = { width: number; height: number };

/** A letter of a label, at the size it is drawn when seen from afar. */
const LETTER = 17;
const GAP = { layer: 200, stack: 64, /** Between arrows that run beside each other. */ lane: 32, firstLane: 48 };

/**
 * Lays linked frames out as a flow: left to right by who leads to whom, branches above each other.
 * `unit` scales everything around the frames, so big screens get big gaps, labels and arrows.
 * Arrows only run in the gaps between the columns, or in lanes above and below all frames, so they never cross a screen.
 */
export function layoutFlow(names: string[], sizes: Map<string, Size>, links: Link[], labelRoom: number, unit: number): { places: Map<string, Point>; arrows: Arrow[]; width: number; height: number } {
  const longest = Math.max(0, ...links.map(({ label }) => label?.length ?? 0));
  const [LAYER_GAP, STACK_GAP, LANE, FIRST_LANE] = [Math.max(GAP.layer, longest * LETTER + 80), GAP.stack, GAP.lane, GAP.firstLane].map((gap) => gap * unit) as [number, number, number, number];
  const layers = layersOf(names, links);
  const layerOf = new Map(layers.flatMap((layer, index) => layer.map((name) => [name, index] as const)));
  const isBack = ({ from, to }: Link) => (layerOf.get(to) ?? 0) <= (layerOf.get(from) ?? 0);
  const isLong = (link: Link) => !isBack(link) && (layerOf.get(link.to) ?? 0) > (layerOf.get(link.from) ?? 0) + 1;
  const above = links.filter(isLong);
  const below = links.filter(isBack);

  const size = (name: string) => sizes.get(name) ?? { width: 0, height: 0 };
  const heights = layers.map((layer) => layer.reduce((sum, name) => sum + size(name).height + labelRoom, 0) + (layer.length - 1) * STACK_GAP);
  const tallest = Math.max(0, ...heights);
  const top = above.length > 0 ? FIRST_LANE + above.length * LANE : 0;
  const places = new Map<string, Point>();
  // Ways back to the first column come in on its left.
  const inset = below.some(({ to }) => layerOf.get(to) === 0) ? LAYER_GAP * 0.4 : 0;
  let x = inset;
  for (const [index, layer] of layers.entries()) {
    // Centred, so a flow without branches is one straight line.
    let y = top + (tallest - (heights[index] ?? 0)) / 2;
    for (const name of layer) {
      places.set(name, { x, y: y + labelRoom });
      y += labelRoom + size(name).height + STACK_GAP;
    }
    x += Math.max(0, ...layer.map((name) => size(name).width)) + LAYER_GAP;
  }

  const bottom = top + tallest;
  const place = (name: string) => places.get(name) ?? { x: 0, y: 0 };
  const layerRight = (name: string) => Math.max(...(layers[layerOf.get(name) ?? 0] ?? [name]).map((each) => place(each).x + size(each).width));
  // Arrows that go over the top leave from the top, and those that go back from the bottom, so they do not cross the rest.
  const height = (link: Link, name: string) => (isLong(link) ? Number.NEGATIVE_INFINITY : isBack(link) ? Number.POSITIVE_INFINITY : place(name).y);
  const outgoing = spread(links, "from", (link) => height(link, link.to));
  const incoming = spread(links, "to", (link) => height(link, link.from));
  const arrows = links.map((link): Arrow => {
    const { from, to, label } = link;
    const start = { x: place(from).x + size(from).width, y: place(from).y + size(from).height * (outgoing.get(link) ?? 0.5) };
    const end = { x: place(to).x, y: place(to).y + size(to).height * (incoming.get(link) ?? 0.5) };
    const text = (at: Point, room: number) => (label ? { label: { text: label, at, room } } : {});
    const lane = isLong(link) ? top - FIRST_LANE + LANE / 2 - above.indexOf(link) * LANE : isBack(link) ? bottom + FIRST_LANE + below.indexOf(link) * LANE : null;
    const out = layerRight(from) + LAYER_GAP * 0.22 + (lane === null ? 0 : below.concat(above).indexOf(link) * 6 * unit);
    if (lane === null) {
      const turn = layerRight(from) + LAYER_GAP / 2;
      const straight = Math.abs(start.y - end.y) < 1;
      return { unit, points: straight ? [start, end] : [start, { x: turn, y: start.y }, { x: turn, y: end.y }, end], ...text({ x: straight ? (start.x + end.x) / 2 : turn, y: straight ? start.y : end.y }, LAYER_GAP * 0.9) };
    }
    const into = end.x - LAYER_GAP * 0.25;
    return { unit, points: [start, { x: out, y: start.y }, { x: out, y: lane }, { x: into, y: lane }, { x: into, y: end.y }, end], ...text({ x: (out + into) / 2, y: lane }, Math.max(LAYER_GAP, Math.abs(out - into) - 40 * unit)) };
  });
  return { places, arrows, width: x - LAYER_GAP + (below.length > 0 || above.length > 0 ? LAYER_GAP * 0.6 : 0), height: bottom + (below.length > 0 ? FIRST_LANE + below.length * LANE : 0) };
}

/** Each frame goes one column after the furthest of those that lead to it. Links that close a circle do not count. */
function layersOf(names: string[], links: Link[]): string[][] {
  const next = new Map<string, string[]>();
  for (const { from, to } of links) next.set(from, [...(next.get(from) ?? []), to]);
  const depth = new Map<string, number>();
  const open = new Set<string>();
  const order: string[] = [];
  const closes = new Set<string>();
  const visit = (name: string) => {
    open.add(name);
    for (const to of next.get(name) ?? []) {
      if (open.has(to)) closes.add(`${name}>${to}`);
      else if (!order.includes(to)) visit(to);
    }
    open.delete(name);
    order.push(name);
  };
  // From the frames nothing leads to, in the order they were added.
  const led = new Set(links.map(({ to }) => to));
  for (const name of [...names.filter((each) => !led.has(each)), ...names]) if (!order.includes(name)) visit(name);
  for (const name of order.reverse()) {
    const own = depth.get(name) ?? 0;
    depth.set(name, own);
    for (const to of next.get(name) ?? []) if (!closes.has(`${name}>${to}`)) depth.set(to, Math.max(depth.get(to) ?? 0, own + 1));
  }
  const layers: string[][] = [];
  for (const name of names) (layers[depth.get(name) ?? 0] ??= []).push(name);
  // Next to what leads there, so arrows cross as little as possible.
  for (const [index, layer] of layers.entries()) {
    const before = layers[index - 1];
    if (!before) continue;
    const middle = (name: string) => {
      const from = links.filter(({ to, from: source }) => to === name && before.includes(source)).map(({ from: source }) => before.indexOf(source));
      return from.length > 0 ? from.reduce((sum, each) => sum + each, 0) / from.length : before.length;
    };
    layer.sort((a, b) => middle(a) - middle(b));
  }
  return layers;
}

/** Where on a frame's side each of its arrows starts or ends, as a share of its height, in the order of where they go. */
function spread(links: Link[], side: "from" | "to", by: (link: Link) => number): Map<Link, number> {
  const shares = new Map<Link, number>();
  for (const name of new Set(links.map((link) => link[side]))) {
    const own = links.filter((link) => link[side] === name).sort((a, b) => (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0));
    for (const [index, link] of own.entries()) shares.set(link, own.length === 1 ? 0.5 : 0.3 + (0.4 * index) / (own.length - 1));
  }
  return shares;
}
