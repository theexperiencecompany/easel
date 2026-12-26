/**
 * Fetches many small pictures in one request and packs them onto one sheet, away from the page.
 * A sheet is never drawn on again once it is handed over: a browser copies an image that is still changing each time it is used.
 */
export type Ask = { id: number; project: string; names: string[] };
/** Where a picture is on the sheet, by its place in the list that was asked for. */
export type Spot = { index: number; x: number; y: number; width: number; height: number };
export type Answer = { id: number; sheet: ImageBitmap | null; spots: Spot[]; error?: string };

const SHEET_WIDTH = 2048;
const MOST_HEIGHT = 200;
/** Empty pixels around each picture, or scaling one would mix in its neighbour. */
const GUTTER = 2;
const page = self as unknown as { onmessage: ((event: MessageEvent<Ask>) => void) | null; postMessage(answer: Answer, move: Transferable[]): void };

page.onmessage = async ({ data: { id, project, names } }) => {
  try {
    const { sheet, spots } = await pack(await load(project, names));
    page.postMessage({ id, sheet, spots }, sheet ? [sheet] : []);
  } catch (error) {
    page.postMessage({ id, sheet: null, spots: [], error: error instanceof Error ? error.message : String(error) }, []);
  }
};

async function load(project: string, names: string[]): Promise<{ index: number; bitmap: ImageBitmap }[]> {
  const response = await fetch(`/small/${project}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ names }) });
  if (!response.ok) throw new Error(`Small pictures: ${response.status}`);
  const data = await response.arrayBuffer();
  const sizes = new Uint32Array(data, 0, names.length);
  let from = sizes.byteLength;
  const files = names.map((_name, index) => {
    const size = sizes[index] ?? 0;
    from += size;
    return { index, bytes: new Uint8Array(data, from - size, size) };
  });
  return Promise.all(files.filter(({ bytes }) => bytes.length > 0).map(async ({ index, bytes }) => ({ index, bitmap: await createImageBitmap(new Blob([bytes], { type: "image/jpeg" })) })));
}

function pack(pictures: { index: number; bitmap: ImageBitmap }[]): { sheet: ImageBitmap | null; spots: Spot[] } {
  if (pictures.length === 0) return { sheet: null, spots: [] };
  let x = GUTTER / 2;
  let y = GUTTER / 2;
  let row = 0;
  // Tallest first, so rows leave little empty.
  const spots = pictures.toSorted((a, b) => b.bitmap.height - a.bitmap.height).map(({ index, bitmap }) => {
    const width = Math.min(bitmap.width, SHEET_WIDTH - GUTTER);
    const height = Math.min(bitmap.height, MOST_HEIGHT);
    if (x + width + GUTTER / 2 > SHEET_WIDTH) {
      x = GUTTER / 2;
      y += row;
      row = 0;
    }
    const spot = { index, bitmap, x, y, width, height };
    x += width + GUTTER;
    row = Math.max(row, height + GUTTER);
    return spot;
  });
  const canvas = new OffscreenCanvas(SHEET_WIDTH, y + row);
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("This web view cannot draw");
  for (const { bitmap, x: left, y: top, width, height } of spots) {
    // First a little larger, so the gutter has the picture's own edge colours.
    context.drawImage(bitmap, 0, 0, width, height, left - GUTTER / 2, top - GUTTER / 2, width + GUTTER, height + GUTTER);
    context.drawImage(bitmap, 0, 0, width, height, left, top, width, height);
    bitmap.close();
  }
  return { sheet: canvas.transferToImageBitmap(), spots: spots.map(({ index, x: left, y: top, width, height }) => ({ index, x: left, y: top, width, height })) };
}
