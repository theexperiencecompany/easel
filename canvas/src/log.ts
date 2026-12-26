/** Writes a line to the server's log. The app has no console, so this is where one looks when something is wrong or slow. */
export function log(text: string) {
  fetch("/api/log", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: `${location.pathname}: ${text}` }) }).catch(() => {});
}
