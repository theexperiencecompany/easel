import { homedir } from "node:os";
import path from "node:path";

/** Easel's own repo. */
export const HOME = path.resolve(import.meta.dirname, "../..");
/** Machine state: the project registry, pictures and caches. */
export const STATE = process.env.EASEL_DIR ?? path.join(homedir(), ".easel");
export const PORT = Number(process.env.EASEL_PORT ?? 4777);
export const ORIGIN = `http://127.0.0.1:${PORT}`;
