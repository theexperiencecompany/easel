// Runs in every design before its code. Plain script, so nothing of the design can run first.
(() => {
  const LONGEST_MS = 4000;
  const QUICK_MS = 200;
  /** The longest that calls and pictures are waited for. */
  const CALLS_MS = 10_000;
  /** How soon an app asks again after a failure, at the latest. */
  const AGAIN_MS = 2500;
  /** Marks an answer that data.ts says never comes. */
  const NEVER = "x-easel-never";
  /** The most that one look at the page counts for. */
  const LOOK_MS = 24;
  // A component that sends people elsewhere would take its design off the canvas, and in a picture all its neighbours. Links the person clicks go to the browser.
  window.navigation?.addEventListener("navigate", (event) => {
    if (event.navigationType !== "reload" && !event.destination.sameDocument && !event.userInitiated && event.cancelable) event.preventDefault();
  });
  // Many designs put the cursor in a field of theirs when they open, which is a second after the click, when the person already types a comment.
  // On the canvas a design gets the keyboard from the person only: by a click in it.
  if (parent !== window && parent.location.pathname.startsWith("/canvas/")) {
    const { focus } = HTMLElement.prototype;
    HTMLElement.prototype.focus = function (...how) { if (document.hasFocus()) focus.apply(this, how); };
    window.focus = () => {};
  }
  const tell = (message) => parent.postMessage({ easel: true, frame: __EASEL__.frame, ...message }, location.origin);

  // Frames share an origin. Each gets its own storage, so one design's saved state never leaks into another.
  const storage = () => {
    const values = new Map();
    return new Proxy({
      getItem: (key) => values.get(String(key)) ?? null,
      setItem: (key, value) => void values.set(String(key), String(value)),
      removeItem: (key) => void values.delete(String(key)),
      clear: () => values.clear(),
      key: (index) => [...values.keys()][index] ?? null,
    }, {
      get: (target, key) => (key === "length" ? values.size : key in target ? target[key] : values.get(key)),
      set: (_target, key, value) => (values.set(key, String(value)), true),
      deleteProperty: (_target, key) => (values.delete(key), true),
      ownKeys: () => [...values.keys()],
      getOwnPropertyDescriptor: (_target, key) => values.has(key) ? { value: values.get(key), enumerable: true, configurable: true } : undefined,
    });
  };
  for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(window, name, { value: storage(), configurable: true });

  // Calls still on their way, so a picture is not taken of a loading state.
  /** By call, what it asks for. */
  const calls = new Map();
  /** An app often tries a call that failed once more, and only then shows that it did. */
  let failedAt = -Infinity;
  const nameOf = (method, address) => `${String(method ?? "GET").toUpperCase()} ${URL.parse(address, location.href)?.pathname.replace(`/data/${__EASEL__.project}/@${__EASEL__.frame}`, "") ?? address}`;
  const { open, send } = XMLHttpRequest.prototype;
  const asked = new WeakMap();
  XMLHttpRequest.prototype.open = function (...call) {
    asked.set(this, call);
    // Before the app's own listeners, so that it hears nothing at all.
    for (const event of ["readystatechange", "progress", "load", "loadend"]) this.addEventListener(event, (news) => {
      if (this.readyState < XMLHttpRequest.HEADERS_RECEIVED || !this.getResponseHeader(NEVER)) return;
      calls.delete(this);
      news.stopImmediatePropagation();
    });
    return open.apply(this, call);
  };
  XMLHttpRequest.prototype.send = function (...body) {
    const [method, address] = asked.get(this) ?? [];
    calls.set(this, nameOf(method, address));
    this.addEventListener("loadend", () => calls.delete(this), { once: true });
    this.addEventListener("load", () => heardFrom(address, this.status), { once: true });
    this.addEventListener("error", () => heardFrom(address, 0), { once: true });
    return send.apply(this, body);
  };
  const { fetch } = window;
  window.fetch = async (...request) => {
    const address = request[0]?.url ?? request[0];
    const call = {};
    const name = nameOf(request[1]?.method ?? request[0]?.method, address);
    calls.set(call, name);
    try {
      const answer = await fetch(...request);
      if (answer.headers.has(NEVER)) return await new Promise(() => calls.delete(call));
      heardFrom(address, answer.status, answer);
      // The head of an answer comes first. The rest can take much longer, and the design waits for that too.
      for (const read of ["json", "text", "blob", "arrayBuffer", "formData"]) {
        const whole = answer[read].bind(answer);
        answer[read] = () => {
          calls.set(answer, name);
          return whole().finally(() => calls.delete(answer));
        };
      }
      return answer;
    } catch (error) {
      if (error?.name !== "AbortError") heardFrom(address, 0);
      throw error;
    } finally {
      calls.delete(call);
    }
  };

  /** Addresses of files that can be replaced while the page runs. */
  __EASEL__.accepted = new Set();

  let failed = false;
  /** What broke the design itself, and the sources that did not answer it. */
  let broken = "";
  const silent = new Map();
  const say = () => {
    const text = [...silent.values(), broken].filter(Boolean).join("\n\n");
    failed = text !== "";
    document.getElementById("easel-error")?.remove();
    if (!failed) return tell({ type: "ready" });
    // The code of a bundle says less about what went wrong, and not where. Module by module is slow, but only for the few that fail.
    if (broken && __EASEL__.bundled) return location.replace(`${location.href}&alone`);
    const box = document.createElement("pre");
    box.id = "easel-error";
    box.style.cssText = "position:fixed;inset:0;z-index:2147483647;margin:0;padding:24px;overflow:auto;background:#2a1214;color:#ffd9d9;font:13px/1.5 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere";
    box.textContent = text;
    document.documentElement.append(box);
    tell({ type: "error", text });
  };
  const show = (text) => {
    broken = text;
    say();
  };
  // A design whose source fails is often just empty, so the frame says what is wrong until the source answers again.
  async function heardFrom(address, status, answer) {
    if (status >= 500) failedAt = performance.now();
    const { origin, pathname } = URL.parse(address, location.href) ?? {};
    if (origin !== location.origin || !pathname.startsWith("/source/")) return;
    if (status > 0 && status < 400) {
      if (!silent.delete(pathname)) return;
    } else {
      const said = await answer?.clone().json().catch(() => null);
      const why = typeof said?.error === "string" ? `: ${said.error}` : "";
      silent.set(pathname, `${pathname} ${status ? `answered ${status}` : "did not answer"}${why}`);
    }
    say();
  }
  // Images and videos only say that they failed. One that is not there shows as such, and designs often have something in its place.
  addEventListener("error", async ({ target }) => {
    const address = target instanceof HTMLImageElement || target instanceof HTMLMediaElement ? target.currentSrc || target.src : target instanceof HTMLSourceElement ? target.src : "";
    if (!address || !URL.parse(address, location.href)?.pathname.startsWith("/source/")) return;
    const answer = await fetch(address, { headers: { range: "bytes=0-0" } }).catch(() => null);
    if (answer?.status !== 404) heardFrom(address, answer?.status ?? 0, answer);
  }, true);

  // Only the app's own files help: library lines and the server's address are noise.
  const readable = (error) => {
    const lines = String(error?.stack ?? error).split("\n");
    const useful = lines.filter((line) => !line.includes("http") || !/\/w\/\w+\/lib\/|\/node_modules\/|\/server\/(runtime|adapters)\//.test(line));
    const message = String(error?.message ?? error);
    if (!useful[0]?.includes(message)) useful.unshift(message);
    return useful.join("\n").replace(/https?:\/\/[^/]+\/w\/[^/]+\/f/g, "").replace(/\?[tv]=[\w.]+/g, "");
  };
  __EASEL__.tell = tell;
  __EASEL__.readable = readable;
  __EASEL__.crashed = (error) => show(readable(error));
  __EASEL__.show = show;
  /** `said` is what the browser said, for when the compiler finds nothing wrong. */
  __EASEL__.failed = async (said) => {
    const response = await fetch(`/api/projects/${__EASEL__.project}/why/${__EASEL__.frame}`);
    const missing = performance.getEntriesByType("resource").filter(({ responseStatus }) => responseStatus >= 400).map(({ name }) => name);
    show((await response.json()).error ?? said ?? ["The design did not load, but every file it imports compiles.", ...missing].join("\n"));
  };
  addEventListener("error", (event) => {
    if (!event.error || broken || __EASEL__.draw) return;
    // An import of something that is not there says neither which file asks for it nor where from.
    if (event.error instanceof SyntaxError) void __EASEL__.failed(readable(event.error));
    else __EASEL__.crashed(event.error);
  });

  const listen = () => {
    const socket = new WebSocket(`ws://${location.host}/events/code-${__EASEL__.code}`);
    socket.onmessage = ({ data }) => __EASEL__.update?.(JSON.parse(data)) ?? location.reload();
    // Something may have been saved while this page was loading, or while the server was away.
    socket.onopen = async () => {
      const changed = Number(await (await fetch(`/w/${__EASEL__.code}/changed/`)).text());
      if (changed > __EASEL__.madeAt) location.reload();
    };
    socket.onclose = () => setTimeout(listen, 1000);
  };
  // The page of a bundle is gone in a second, and nothing in it can be replaced.
  if (!__EASEL__.bundled) listen();

  /** Resolves with the calls and pictures that had still not come after `callsLongest`. */
  __EASEL__.rest = async (quiet, patience, longest, callsLongest = longest) => {
    let changedAt = performance.now();
    const changed = () => { changedAt = performance.now(); };
    const page = new MutationObserver(changed);
    page.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    const loads = new PerformanceObserver(changed);
    loads.observe({ type: "resource" });
    const start = performance.now();
    // Pages share one thread. Time another one held it is no time in which this one could have changed.
    let calm = 0;
    let looked = start;
    let last = changedAt;
    // Some designs never stop moving. They get `patience`, and only what is still loading gets longer.
    const coming = () => [
      ...calls.values(),
      ...[...document.images].filter((image) => !image.complete && image.loading !== "lazy").map((image) => nameOf("GET", image.currentSrc || image.src)),
      // One that only wants to know its length may stop there, and is not waited for.
      ...[...document.querySelectorAll("video")].filter((video) => video.networkState === HTMLMediaElement.NETWORK_LOADING && video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA && !video.error).map((video) => nameOf("GET", video.currentSrc)),
    ];
    const loading = () => coming().length > 0 || document.fonts.status !== "loaded" || performance.now() - failedAt < AGAIN_MS;
    const limit = () => (coming().length > 0 || performance.now() - failedAt < AGAIN_MS ? callsLongest : loading() ? longest : patience);
    while (performance.now() - start < limit() && (calm < quiet || loading())) {
      await new Promise((resolve) => setTimeout(resolve, 16));
      calm = changedAt === last ? calm + Math.min(performance.now() - looked, LOOK_MS) : 0;
      last = changedAt;
      looked = performance.now();
      // A picture shows where an entrance animation ends, not where it was.
      if (calm > quiet / 2) for (const animation of document.getAnimations()) if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
    }
    page.disconnect();
    loads.disconnect();
    return [...new Set(coming())];
  };
  __EASEL__.settle = async (quiet) => {
    // Someone who clicked does not wait for a clock to stop ticking, only for what still loads.
    const late = await __EASEL__.rest(quiet, __EASEL__.quick ? QUICK_MS : LONGEST_MS, LONGEST_MS, __EASEL__.quick ? LONGEST_MS : CALLS_MS);
    if (!failed) tell({ type: "ready", late });
  };
})();
