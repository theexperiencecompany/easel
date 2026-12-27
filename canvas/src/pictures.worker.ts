/**
 * Fetches pictures and packs them onto one sheet, away from the page.
 * What it hands over are plain pixels: the graphics chip takes those as they are.
 */
export type Ask = { id: number; project: string; level: number; pictures: { name: string; version: number }[]; mostSide: number };
/** Where a picture is on the sheet, by its place in the list that was asked for. */
export type Spot = { index: number; x: number; y: number; width: number; height: number };
export type Answer = { id: number; pixels: Uint8Array | null; width: number; height: number; spots: Spot[]; errors: string[] };

/** Saved sizes of a picture, as a share of the design's own size. Each is half the next, so none is ever drawn at less than half its size. `shrink` makes a size nobody saved. */
export const LEVELS = [
  { suffix: ".s.rgba", scale: 0.125, shrink: 1 },
  { suffix: ".m.jpg", scale: 0.25, shrink: 0.5 },
  { suffix: ".m.jpg", scale: 0.5, shrink: 1 },
  { suffix: ".l.jpg", scale: 1, shrink: 1 },
  { suffix: ".png", scale: 2, shrink: 1 },
] as const;

const WIDTHS = [512, 1024, 2048];
/** Empty pixels around each picture, or scaling one would mix in its neighbour. */
const GUTTER = 2;
type Loaded = { index: number; bitmap: ImageBitmap };
/** A picture that needs no unpacking: one number for each pixel. */
type Plain = { index: number; width: number; height: number; pixels: Uint32Array };

if (typeof document === "undefined" && typeof self !== "undefined") {
  const page = self as unknown as { onmessage: ((event: MessageEvent<Ask>) => void) | null; postMessage(answer: Answer, move: Transferable[]): void };
  page.onmessage = async ({ data: ask }) => {
    const errors: string[] = [];
    try {
      const { shrink } = LEVELS[ask.level] ?? LEVELS[0];
      const sheet = ask.level === 0 ? packPixels(await loadSmall(ask), ask.mostSide) : pack(await loadEach(ask, errors), shrink, ask.mostSide);
      page.postMessage({ id: ask.id, ...sheet, errors }, sheet.pixels ? [sheet.pixels.buffer] : []);
    } catch (error) {
      page.postMessage({ id: ask.id, pixels: null, width: 0, height: 0, spots: [], errors: [error instanceof Error ? error.message : String(error)] }, []);
    }
  };
}

/** The smallest size of hundreds in one request. One each would take most of the time. */
async function loadSmall({ project, pictures }: Ask): Promise<Plain[]> {
  const response = await fetch(`/small/${project}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ names: pictures.map(({ name }) => name) }) });
  if (!response.ok) throw new Error(`Small pictures: ${response.status}`);
  const data = await response.arrayBuffer();
  const sizes = new Uint32Array(data, 0, pictures.length);
  let from = sizes.byteLength;
  return pictures.flatMap((_picture, index) => {
    const size = sizes[index] ?? 0;
    from += size;
    if (size === 0) return [];
    const [width = 0, height = 0] = new Uint32Array(data.slice(from - size, from - size + 8));
    return [{ index, width, height, pixels: new Uint32Array(data.slice(from - size + 8, from)) }];
  });
}

async function loadEach({ project, level, pictures }: Ask, errors: string[]): Promise<Loaded[]> {
  const loaded = await Promise.all(pictures.map(async ({ name, version }, index) => {
    const url = `/shots/${project}/${name}${LEVELS[level]?.suffix}?${version}`;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${response.status}`);
      return { index, bitmap: await createImageBitmap(await response.blob()) };
    } catch (error) {
      errors.push(`${url}: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }));
  return loaded.filter((each) => each !== null);
}

/** Finds a place for each on one sheet. What has no room is left out, and asked for again with the next ones. */
function arrange<T extends { width: number; height: number }>(sized: T[], mostSide: number): { spots: (T & { x: number; y: number })[]; left: T[]; width: number; height: number } {
  const area = sized.reduce((sum, { width, height }) => sum + (width + GUTTER) * (height + GUTTER), 0);
  const widest = Math.max(...sized.map(({ width }) => width)) + GUTTER;
  const width = Math.max(widest, WIDTHS.find((side) => side * side >= area) ?? 2048);
  let x = GUTTER / 2;
  let y = GUTTER / 2;
  let row = 0;
  const spots: (T & { x: number; y: number })[] = [];
  const left: T[] = [];
  // Tallest first, so rows leave little empty.
  for (const each of sized.sort((a, b) => b.height - a.height)) {
    if (x + each.width + GUTTER / 2 > width) {
      x = GUTTER / 2;
      y += row;
      row = 0;
    }
    if (y + each.height + GUTTER / 2 > mostSide) {
      left.push(each);
      continue;
    }
    spots.push({ ...each, x, y });
    x += each.width + GUTTER;
    row = Math.max(row, each.height + GUTTER);
  }
  return { spots, left, width, height: Math.ceil(y + row) };
}

/** Copies plain pixels onto a sheet. No browser machinery takes part, so nothing on screen waits for it. */
function packPixels(pictures: Plain[], mostSide: number): Omit<Answer, "id" | "errors"> {
  if (pictures.length === 0) return { pixels: null, width: 0, height: 0, spots: [] };
  const { spots, width, height } = arrange(pictures, mostSide);
  const sheet = new Uint32Array(width * height);
  for (const { x, y, width: wide, height: high, pixels } of spots) {
    // One pixel more on each side has the picture's own edge colours, for when it is scaled.
    for (let row = -1; row <= high; row++) {
      const from = Math.min(Math.max(row, 0), high - 1) * wide;
      const to = (y + row) * width + x;
      sheet.set(pixels.subarray(from, from + wide), to);
      sheet[to - 1] = pixels[from] as number;
      sheet[to + wide] = pixels[from + wide - 1] as number;
    }
  }
  return { pixels: new Uint8Array(sheet.buffer), width, height, spots: spots.map(({ index, x, y, width: wide, height: high }) => ({ index, x, y, width: wide, height: high })) };
}

function pack(pictures: Loaded[], shrink: number, mostSide: number): Omit<Answer, "id" | "errors"> {
  if (pictures.length === 0) return { pixels: null, width: 0, height: 0, spots: [] };
  const sized = pictures.map(({ index, bitmap }) => ({ index, bitmap, width: Math.min(Math.ceil(bitmap.width * shrink), mostSide - GUTTER), height: Math.min(Math.ceil(bitmap.height * shrink), mostSide - GUTTER) }));
  const { spots, left, width, height } = arrange(sized, mostSide);
  for (const { bitmap } of left) bitmap.close();
  const context = new OffscreenCanvas(width, height).getContext("2d", { alpha: false, willReadFrequently: true });
  if (!context) throw new Error("This web view cannot draw");
  context.imageSmoothingQuality = "high";
  for (const { bitmap, x: left, y: top, width: wide, height: high } of spots) {
    // First a little larger, so the gutter has the picture's own edge colours.
    context.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height, left - GUTTER / 2, top - GUTTER / 2, wide + GUTTER, high + GUTTER);
    context.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height, left, top, wide, high);
    bitmap.close();
  }
  const { buffer } = context.getImageData(0, 0, width, height).data;
  return { pixels: new Uint8Array(buffer), width, height, spots: spots.map(({ index, x: left, y: top, width: wide, height: high }) => ({ index, x: left, y: top, width: wide, height: high })) };
}
