import type { Unit } from "./circle";
import { ZONES } from "./zones";

export interface Region {
  /** Where to start the map, or nothing for the usual US view. */
  center?: [lng: number, lat: number];
  /** For the size of circles and boxes. */
  unit: Unit;
  /** For the area of a shape: square miles in the US, and square km anywhere else or if we can't tell. */
  areaUnit: Unit;
}

/**
 * Guess a visitor's region from their device's time zone. It needs no permission, and it never
 * leaves the browser. Time zones that say nothing about the place, such as UTC, get the US view.
 */
export function regionOf(timeZone: string | undefined): Region {
  const [area = "", ...rest] = (timeZone ?? "").split("/");
  const cities = Object.hasOwn(ZONES, area) ? ` ${ZONES[area]} ` : "";
  const name = ` ${rest.join("/")}:`;
  const at = cities.indexOf(name);
  const found = at < 0 ? null : /^(-?\d+),(-?\d+)([um]?) /.exec(cities.slice(at + name.length));
  if (!found) return { unit: "miles", areaUnit: "km" };
  if (found[3] === "u") return { unit: "miles", areaUnit: "miles" };
  return { center: [Number(found[2]), Number(found[1])], unit: found[3] === "m" ? "miles" : "km", areaUnit: "km" };
}

/** Boxes with every US block that has people, as [west, south, east, north]. */
export const US_BOXES = [
  [-125, 24.4, -66.8, 49.5], // The lower 48
  [-161, 18.8, -154.5, 22.5], // Hawaii
  [-180, 51, -129.8, 71.6], // Alaska
  [173, 51, 180, 54], // Alaska past the 180 degree line
  [-68, 17.8, -65.2, 18.6], // Puerto Rico
] as const;

/** Whether a box may have US blocks in it. It can be in any copy of the world. */
export function nearUS([west, south, east, north]: [number, number, number, number]): boolean {
  return US_BOXES.some(([w, s, e, n]) => {
    if (south > n || north < s) return false;
    // Move the US box to the first copy of the world where it ends east of the shape's start.
    const shift = Math.ceil((west - e) / 360) * 360;
    return w + shift <= east;
  });
}
