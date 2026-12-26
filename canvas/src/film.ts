const films = (name: string) => [...((document.getElementById(`frame-${name}`) as HTMLIFrameElement | null)?.contentDocument?.querySelectorAll<HTMLMediaElement>("video, audio") ?? [])];

/** A design with something playing must stay, whatever else is looked at. */
export const isPlaying = (name: string) => films(name).some(({ paused }) => !paused);

/** Plays or pauses the design's video. False when it has none. */
export function playOrPause(name: string): boolean {
  const [film] = films(name);
  if (!film) return false;
  if (film.paused) void film.play();
  else film.pause();
  return true;
}
