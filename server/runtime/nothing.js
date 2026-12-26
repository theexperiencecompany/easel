// Stands in for a Node module in the browser. EventEmitter is the one shared code really uses there.
export class EventEmitter {
  #listeners = new Map();
  on(name, listener) { this.#listeners.set(name, [...(this.#listeners.get(name) ?? []), listener]); return this; }
  addListener(name, listener) { return this.on(name, listener); }
  off(name, listener) { this.#listeners.set(name, (this.#listeners.get(name) ?? []).filter((other) => other !== listener)); return this; }
  removeListener(name, listener) { return this.off(name, listener); }
  removeAllListeners(name) { if (name === undefined) this.#listeners.clear(); else this.#listeners.delete(name); return this; }
  setMaxListeners() { return this; }
  listenerCount(name) { return this.#listeners.get(name)?.length ?? 0; }
  emit(name, ...values) { const listeners = this.#listeners.get(name) ?? []; for (const listener of listeners) listener(...values); return listeners.length > 0; }
}
export default EventEmitter;
