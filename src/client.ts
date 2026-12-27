/** Asks the background worker to count people. See count/worker.ts. */
import type { Point } from "./circle";
import { DATA_URL, WORLD_URL } from "./config";
import { toGrid } from "./count/count";
import CountWorker from "./count/worker?worker&inline";
import type { Dots } from "./count/dots";
import type { Reply, Request } from "./count/worker";
import { nearUS } from "./region";
import type { Counts } from "./result";

/** The west, south, east and north edges of an outline. */
export function edges(outline: Point[]): [number, number, number, number] {
  const lngs = outline.map(([lng]) => lng);
  const lats = outline.map(([, lat]) => lat);
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
}

const waiting = new Map<number, { resolve(found: Counts | Dots): void; reject(error: Error): void }>();
let last = 0;
let worker: Worker | undefined;

function send(request: Request): void {
  if (!worker) {
    worker = new CountWorker();
    worker.addEventListener("message", ({ data }: MessageEvent<Reply>) => {
      const asked = waiting.get(data.id);
      waiting.delete(data.id);
      if ("found" in data) asked?.resolve(data.found);
      else asked?.reject(new Error(data.error));
    });
    worker.addEventListener("error", (event) => {
      // It stopped, for example because the phone ran out of memory. The next shape gets a new one.
      worker?.terminate();
      worker = undefined;
      for (const { reject } of waiting.values()) reject(new Error(event.message || "Counting stopped"));
      waiting.clear();
    });
    const full = (url: string) => new URL(url, location.href).href;
    send({ type: "start", us: full(DATA_URL), world: WORLD_URL && full(WORLD_URL) });
  }
  worker.postMessage(request);
}

const place = (outline: Point[], only?: Only) => ({
  ring: outline.flatMap(([lng, lat]) => toGrid(lng, lat)),
  nearUS: only ? only === "us" : nearUS(edges(outline)),
  isUS: only === "us",
});

/** A state or a foreign country needs only one of the two sets of data. */
type Only = "us" | "world";

/** Counts asked for before the map was there, by outline. */
const early = new Map<string, Promise<Counts>>();

/** Count the people in an outline. */
export function findPeople(outline: Point[]): Promise<Counts> {
  const key = outline.join();
  const found = early.get(key);
  if (found) {
    early.delete(key);
    return found;
  }
  return ask("count", outline) as Promise<Counts>;
}

function ask(type: "count" | "dots", outline: Point[], only?: Only): Promise<Counts | Dots> {
  return new Promise((resolve, reject) => {
    const id = ++last;
    waiting.set(id, { resolve, reject });
    send({ type, id, ...place(outline, only) });
  });
}

/** Find where the people in an outline live. Small shapes get no dots. */
export const findDots = (outline: Point[], only?: Only) => ask("dots", outline, only) as Promise<Dots>;

/** Start counting an outline that `findPeople` will be asked about later. */
export function findEarly(outline: Point[]): Promise<Counts> {
  const found = findPeople(outline);
  early.set(outline.join(), found);
  return found;
}

/** Get ready for a shape somewhere in the area on screen, unless that is much of the world. */
export function prepare([west, south, east, north]: [number, number, number, number]): void {
  const [x, y] = [(west + east) / 2, (south + north) / 2];
  const outline: Point[] =
    east - west > 40
      ? [[x, y], [x + 1e-3, y], [x, y + 1e-3]]
      : [[west, north], [east, north], [east, south], [west, south]];
  send({ type: "prepare", ...place(outline), nearUS: nearUS([west, south, east, north]) });
}

/** Start loading the tiles that a line touches. */
export function loadTiles(line: Point[], isNew: boolean): void {
  send({ type: "load", isNew, ...place(line) });
}
