const RETRY_MS = 1000;

/** Hears what the server says about one topic, and connects again when it restarts. `onOpen` runs on every connection. */
export function listen(topic: string, onMessage: (message: unknown) => void, onOpen?: () => void): () => void {
  let socket: WebSocket;
  let retry: ReturnType<typeof setTimeout>;
  let stopped = false;
  const connect = () => {
    socket = new WebSocket(`ws://${location.host}/events/${topic}`);
    socket.onopen = () => onOpen?.();
    socket.onmessage = ({ data }) => onMessage(JSON.parse(data as string));
    socket.onclose = () => { if (!stopped) retry = setTimeout(connect, RETRY_MS); };
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    socket.close();
  };
}
