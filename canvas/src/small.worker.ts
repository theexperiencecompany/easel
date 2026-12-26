/**
 * Fetches many small pictures in one request and decodes them, away from the page.
 * Decoding hundreds at once in the page would hold up its next frames.
 */
export type Ask = { id: number; project: string; names: string[] };
/** Some of what was asked for, by its place in the list. `done` comes with the last. */
export type Answer = { id: number; pictures: { index: number; bitmap: ImageBitmap }[]; done: boolean; error?: string };

const AT_ONCE = 24;
const page = self as unknown as { onmessage: ((event: MessageEvent<Ask>) => void) | null; postMessage(answer: Answer, move: Transferable[]): void };

page.onmessage = async ({ data: { id, project, names } }) => {
  try {
    const response = await fetch(`/small/${project}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ names }) });
    if (!response.ok) throw new Error(`Small pictures: ${response.status}`);
    const data = await response.arrayBuffer();
    const sizes = new Uint32Array(data, 0, names.length);
    let from = sizes.byteLength;
    const files = names.map((_name, index) => {
      const size = sizes[index] ?? 0;
      from += size;
      return { index, bytes: new Uint8Array(data, from - size, size) };
    }).filter(({ bytes }) => bytes.length > 0);
    for (let start = 0; start < files.length; start += AT_ONCE) {
      const pictures = await Promise.all(files.slice(start, start + AT_ONCE).map(async ({ index, bytes }) => ({ index, bitmap: await createImageBitmap(new Blob([bytes], { type: "image/jpeg" })) })));
      page.postMessage({ id, pictures, done: false }, pictures.map(({ bitmap }) => bitmap));
    }
    page.postMessage({ id, pictures: [], done: true }, []);
  } catch (error) {
    page.postMessage({ id, pictures: [], done: true, error: error instanceof Error ? error.message : String(error) }, []);
  }
};
