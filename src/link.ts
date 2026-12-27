import { MIN_RADIUS, type Point, type Unit } from "./circle";
import { signedArea } from "./count/area";
import { GRID_SIZE } from "./count/count";
import { largestLoop } from "./loop";
import { centerOf, outlineOf, withCenter, type Shape, type Sized } from "./shape";

const MAX_POINTS = 200;
/** How many shapes can be compared. */
export const MAX_SHAPES = 4;
/** The longest name for a shape. */
export const MAX_NAME = 30;
const MAX_LINK = 9500;
const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Drop points that are within `tolerance` of a straight line between the points kept. */
function simplify(ring: number[], tolerance: number): number[] {
  const n = ring.length / 2;
  const x = (i: number) => ring[(i % n) * 2]!;
  const y = (i: number) => ring[(i % n) * 2 + 1]!;
  const keep = new Set([0]);
  const parts: [number, number][] = [[0, n]];
  for (let part = parts.pop(); part; part = parts.pop()) {
    const [from, to] = part;
    const dx = x(to) - x(from);
    const dy = y(to) - y(from);
    const length2 = dx * dx + dy * dy;
    let farthest = 0;
    let distance = tolerance;
    for (let i = from + 1; i < to; i++) {
      const px = x(i) - x(from);
      const py = y(i) - y(from);
      const t = length2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / length2)) : 0;
      const away = Math.hypot(px - t * dx, py - t * dy);
      if (away > distance) [farthest, distance] = [i, away];
    }
    if (!farthest) continue;
    keep.add(farthest);
    parts.push([from, farthest], [farthest, to]);
  }
  return [...keep].sort((a, b) => a - b).flatMap((i) => [x(i), y(i)]);
}

/** Round to multiples of `step`, leaving out repeated points. */
function round(ring: number[], step: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < ring.length; i += 2) {
    const x = Math.round(ring[i]! / step) * step;
    const y = Math.round(ring[i + 1]! / step) * step;
    if (x !== out.at(-2) || y !== out.at(-1)) out.push(x, y);
  }
  while (out.length > 2 && out[0] === out.at(-2) && out[1] === out.at(-1)) out.splice(-2);
  return out;
}

/**
 * Turn a hand-drawn line, in grid units, into the loop to count: no crossings, and few enough
 * points for a short link. `pixel` is the size of a screen pixel, so the change is too small to see.
 */
export function tidyRing(line: number[], pixel: number): number[] {
  const clamped = line.map((value, i) => (i % 2 ? Math.max(0, Math.min(GRID_SIZE, value)) : value));
  const loop = largestLoop(clamped);
  let tolerance = pixel / 2;
  let ring = simplify(loop, tolerance);
  while (ring.length / 2 > MAX_POINTS) ring = simplify(loop, (tolerance *= 1.5));
  const step = 2 ** Math.max(0, Math.floor(Math.log2(tolerance)));
  ring = round(ring, step);
  // Moving points can make new crossings. Each pass removes at least one point, so this ends.
  for (let next = largestLoop(ring); next.length < ring.length; next = largestLoop(ring)) {
    ring = round(next, step);
  }
  // After scrolling round the globe, x can be a whole world or more away.
  let west = Infinity;
  for (let i = 0; i < ring.length; i += 2) west = Math.min(west, ring[i]!);
  const shift = Math.floor(west / GRID_SIZE) * GRID_SIZE;
  return ring.map((value, i) => (i % 2 ? value : value - shift));
}

/** Put a center in the usual -180 to 180, to about a meter, which is as exact as links are. */
export function tidySized(shape: Sized): Sized {
  const [lng, lat] = centerOf(shape);
  const wrapped = lng - 360 * Math.floor((lng + 180) / 360);
  return withCenter(shape, [Number(wrapped.toFixed(5)), Number(lat.toFixed(5))]);
}

/** Five bits a character, lowest first; the sixth says more follow. Negatives go on odd numbers. */
function encodeNumbers(values: number[]): string {
  let text = "";
  for (const value of values) {
    let rest = value < 0 ? -value * 2 - 1 : value * 2;
    for (; rest > 31; rest = Math.floor(rest / 32)) text += DIGITS[32 + (rest % 32)];
    text += DIGITS[rest];
  }
  return text;
}

function decodeNumbers(text: string): number[] | undefined {
  const values: number[] = [];
  let value = 0;
  let scale = 1;
  for (const character of text) {
    const digit = DIGITS.indexOf(character);
    if (digit < 0 || scale > 2 ** 30) return undefined;
    value += (digit % 32) * scale;
    scale *= 32;
    if (digit > 31) continue;
    values.push(value % 2 ? -(value + 1) / 2 : value / 2);
    value = 0;
    scale = 1;
  }
  return scale === 1 ? values : undefined; // Otherwise the end is missing.
}

function encodeRing(ring: number[]): string {
  let power = 0;
  while (power < 20 && ring.every((value) => value % 2 ** (power + 1) === 0)) power++;
  const small = ring.map((value) => value / 2 ** power);
  return encodeNumbers([power, ...small.map((value, i) => value - (small[i - 2] ?? 0))]);
}

function decodeRing(text: string): number[] | undefined {
  const [power, ...steps] = decodeNumbers(text) ?? [];
  if (power === undefined || power < 0 || power > 20) return undefined;
  if (steps.length % 2 || steps.length < 6 || steps.length > MAX_POINTS * 2) return undefined;
  const ring: number[] = [];
  for (const [i, step] of steps.entries()) {
    const value = step * 2 ** power + (ring[i - 2] ?? 0);
    if (value < 0 || value > GRID_SIZE * (i % 2 ? 1 : 2)) return undefined;
    ring.push(value);
  }
  const usable = signedArea(ring) !== 0 && largestLoop(ring).length === ring.length;
  return usable ? ring : undefined;
}

/**
 * The part of the address after "#". It never leaves the browser, so no server sees the shapes.
 * Each shape is an "s", a "c", an "r" or a "p" (freehand, circle, rectangle or place), in order, with an "n" after
 * it if it was named. An "a" says to show how big they are. Links from before shapes could be compared still work.
 */
export function writeLink(shapes: Shape[], version: string, names: (string | undefined)[] = [], showArea = false): string {
  const parts = shapes.map((shape, i) => {
    const name = names[i] ? `&n=${encodeURIComponent(names[i])}` : "";
    if ("place" in shape) return `p=${shape.place}${name}`;
    if ("ring" in shape) return `s=${encodeRing(shape.ring)}${name}`;
    if ("circle" in shape) return `c=${shape.circle.center.join()},${shape.circle.radius}${shape.circle.unit}${name}`;
    const { center, width, height, unit } = shape.box;
    return `r=${center.join()},${width}x${height}${unit}${name}`;
  });
  return `#${[...parts, ...(showArea ? ["a=1"] : []), `v=${version}`].join("&")}`;
}

/** Read "lng,lat,size", where a box has "width x height" for its size. */
function decodeSized(text: string, isBox: boolean): Sized | undefined {
  const number = "(\\d+(?:\\.\\d+)?)";
  const found = new RegExp(`^(-?${number}),(-?${number}),${number}${isBox ? `x${number}` : "()"}(miles|km)$`).exec(text);
  if (!found) return undefined;
  const center: Point = [Number(found[1]), Number(found[3])];
  const [size, height, unit] = [Number(found[5]), Number(found[6]), found[7] as Unit];
  const shape: Sized = isBox ? { box: { center, width: size, height, unit } } : { circle: { center, radius: size, unit } };
  if (Math.abs(center[0]) > 180 || Math.abs(center[1]) > 85 || size < MIN_RADIUS) return undefined;
  if ((isBox && height < MIN_RADIUS) || !outlineOf(shape)) return undefined;
  return shape;
}

/** Tidy a name someone typed or sent. It is only ever shown as plain text. */
export function tidyName(text: string): string | undefined {
  const plain = text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  return [...plain].slice(0, MAX_NAME).join("").trim() || undefined;
}

/** The code of a place. See pick.ts. */
const PLACE = /^[A-Z]{2,3}(-[A-Z0-9]{1,40})?$/;

/** What the same data was called in older links. */
const RENAMED: Record<string, string> = {
  "6a5ab34a0f": "726d814db5",
  "5b20f9a2ed": "726d814db5",
};

/** Read a link's shapes, their names and the data version, or nothing if any shape is damaged. */
export function readLink(
  hash: string,
): { shapes: Shape[]; names: (string | undefined)[]; showArea: boolean; version: string } | undefined {
  if (hash.length > MAX_LINK) return undefined;
  const parts = new URLSearchParams(hash.replace(/^#/, ""));
  const shapes: Shape[] = [];
  const names: (string | undefined)[] = [];
  for (const [name, text] of parts) {
    if (name === "n" && shapes.length) names[shapes.length - 1] = tidyName(text);
    if (name !== "s" && name !== "c" && name !== "r" && name !== "p") continue;
    const ring = name === "s" ? decodeRing(text) : undefined;
    const sized = name === "c" || name === "r" ? decodeSized(text, name === "r") : undefined;
    if (shapes.length === MAX_SHAPES) return undefined;
    if (ring) shapes.push({ ring });
    else if (name === "p" && PLACE.test(text)) shapes.push({ place: text });
    else if (sized) shapes.push(sized);
    else return undefined;
    names.push(undefined);
  }
  if (!shapes.length) return undefined;
  const version = (parts.get("v") ?? "").split("-").map((v) => RENAMED[v] ?? v).join("-");
  return { shapes, names, showArea: parts.get("a") === "1", version };
}
