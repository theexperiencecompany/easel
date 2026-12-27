/** The past that is shown, so there mostly is a report on both sides of it. */
const BEHIND_MS = 8;
/** How far the last speed is carried on when the next report is late. */
const AHEAD_MS = 14;
/** Without a report for this long the hand has stopped. */
const STOPPED_MS = 28;
const SPEED_MS = 14;
const KEPT = 12;

type Report = { at: number; values: number[] };

/**
 * Makes the uneven reports of a trackpad an even movement.
 * They come at their own pace: some frames get two and some none, and a steady hand looks jerky, at any number of frames a second.
 * So a frame does not add up what came, it asks where the fingers are at its own time.
 */
export class Steady {
  #reports: Report[] = [];
  #total: number[];

  constructor(values: number) {
    this.#total = Array.from({ length: values }, () => 0);
  }

  /** The hand moved by this much. `at` is when, not when one heard of it. */
  add(at: number, by: number[]) {
    const last = this.#reports.at(-1);
    // After a pause it starts from here. The frame before had nothing to show.
    if (!last || at - last.at > STOPPED_MS) this.#reports = [{ at: at - 8, values: [...this.#total] }];
    this.#total = this.#total.map((value, index) => value + (by[index] ?? 0));
    const values = [...this.#total];
    const before = this.#reports.at(-1) as Report;
    // Two at the same moment are one.
    if (at - before.at < 0.5) before.values = values;
    else this.#reports.push({ at, values });
    if (this.#reports.length > KEPT) this.#reports.shift();
  }

  /** How far it has moved in all at this time, and whether it has stopped there. */
  read(now: number): { values: number[]; isOver: boolean } {
    const last = this.#reports.at(-1);
    if (!last || now - last.at > STOPPED_MS) return { values: this.#total, isOver: true };
    const time = now - BEHIND_MS;
    const next = this.#reports.findIndex(({ at }) => at >= time);
    if (next === 0) return { values: (this.#reports[0] as Report).values, isOver: false };
    if (next > 0) return { values: between(this.#reports[next - 1] as Report, this.#reports[next] as Report, time), isOver: false };
    // The next one is late. Two that came close together say little about the speed, so it is taken over a longer while.
    const from = this.#reports.findLast(({ at }) => last.at - at >= SPEED_MS);
    return { values: from ? between(from, last, Math.min(time, last.at + AHEAD_MS)) : last.values, isOver: false };
  }
}

/** Where it is at a time, on the straight line through two reports. */
const between = (from: Report, to: Report, time: number) => from.values.map((value, index) => value + (((to.values[index] ?? 0) - value) * (time - from.at)) / (to.at - from.at));

const FALLBACK_HERTZ = 60;
/** How much of a difference between the display's rhythm and the browser's clock is taken over in each frame. */
const FOLLOWS = 0.08;
/** After this many missed frames it starts anew. */
const LOST = 12;

/**
 * When a frame is on screen. A display shows one after the other in an even rhythm.
 * What the browser says instead wobbles by several milliseconds, and moving by that is as jerky as not moving evenly.
 */
export class Rhythm {
  #last = 0;

  /** The even time of the frame that the browser says began at `now`. */
  tick(now: number, hertz: number = FALLBACK_HERTZ): number {
    const every = 1000 / hertz;
    const frames = Math.max(1, Math.round((now - this.#last) / every));
    if (this.#last === 0 || frames > LOST) return (this.#last = now);
    const even = this.#last + frames * every;
    this.#last = even + (now - even) * FOLLOWS;
    return this.#last;
  }
}
