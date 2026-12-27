import type { Point, Unit } from "./circle";
import { METERS } from "./circle";
import { toGrid, toOutline } from "./count/count";

// The Earth's size and flatness (WGS 84).
const B = 6356752.314245;
const E = 0.0818191908426;
const RADIANS = Math.PI / 180;
/** Longest piece of an edge to treat as simple, in grid units: a quarter of a degree. */
const STEP = 2 ** 24 / 1440;

/** The area from the equator to a latitude, for each radian of longitude, over half the pole's distance squared. */
function toEquator(lat: number): number {
  const sin = Math.sin(lat * RADIANS);
  return sin / (1 - (E * sin) ** 2) + Math.atanh(E * sin) / E;
}

/** How many square meters of ground, or water, an outline covers. Its edges are straight on this map. */
export function areaOf(outline: Point[]): number {
  let sum = 0;
  let before = outline.at(-1)!;
  for (const point of outline) {
    const [ax, ay] = toGrid(...before);
    const [bx, by] = toGrid(...point);
    const steps = Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay)) / STEP) || 1;
    // Simpson's rule on each piece. The latitude bends between the ends of an edge.
    const at = (share: number) => toEquator(toOutline([ax, ay + (by - ay) * share])[0]![1]);
    for (let i = 0; i < steps; i++) {
      const mean = (at(i / steps) + 4 * at((i + 0.5) / steps) + at((i + 1) / steps)) / 6;
      sum += (mean * (point[0] - before[0]) * RADIANS) / steps;
    }
    before = point;
  }
  return Math.abs(sum * B ** 2) / 2;
}

const rounded = (value: number, digits: number) =>
  Number(value.toPrecision(digits)).toLocaleString("en-US", { maximumFractionDigits: 6 });

function inUnit(meters: number, unit: Unit): string {
  const area = meters / METERS[unit] ** 2;
  if (area >= 0.1) return `${rounded(area, 3)} sq ${unit === "miles" ? "mi" : "km"}`;
  return unit === "miles" ? `${rounded(area * 640, 3)} acres` : `${rounded(meters, 3)} sq m`;
}

const other = (unit: Unit): Unit => (unit === "miles" ? "km" : "miles");

/** An area in square meters in words, with the visitor's unit first, such as "78.5 sq mi (203 sq km)". */
export function areaInWords(meters: number, unit: Unit): string {
  return `${inUnit(meters, unit)} (${inUnit(meters, other(unit))})`;
}

/** How closely people live in an area, in words. Estimates are rounded more. */
export function describeDensity(meters: number, unit: Unit, people: number, isEstimate: boolean): string {
  const per = (one: Unit) => rounded((people * METERS[one] ** 2) / meters, isEstimate ? 2 : 3);
  const name = (one: Unit) => (one === "miles" ? "square mile" : "square km");
  if (people < 0.5) return "The area includes water.";
  return `That's ${per(unit)} people per ${name(unit)}, or ${per(other(unit))} per ${name(other(unit))}, water included.`;
}
