import type { Point } from "./circle";

const RADIANS = Math.PI / 180;
/** How far the Earth is from a perfect ball (WGS 84, eccentricity squared). */
const E2 = 0.00669437999014;
const E = Math.sqrt(E2);

const area = (sin: number) => (1 - E2) * (sin / (1 - E2 * sin ** 2) + Math.atanh(E * sin) / E);
const POLE = area(1);

/** The latitude on a perfect ball where every area is the same as on the real Earth. In radians. */
const toBall = (lat: number) => Math.asin(area(Math.sin(lat * RADIANS)) / POLE);

const fromBall = (b: number) =>
  (b +
    (E2 / 3 + (31 * E2 ** 2) / 180 + (517 * E2 ** 3) / 5040) * Math.sin(2 * b) +
    ((23 * E2 ** 2) / 360 + (251 * E2 ** 3) / 3780) * Math.sin(4 * b) +
    ((761 * E2 ** 3) / 45360) * Math.sin(6 * b)) /
  RADIANS;

/**
 * Move an outline so that `from` lands on `to`, keeping its true size on the ground: on this map
 * it grows toward the poles. Gives nothing if it would come too near a pole to show.
 *
 * It turns around the globe as one stiff piece, with north still up at `to`.
 */
export function moveOutline(outline: Point[], from: Point, to: Point): Point[] | undefined {
  const turn = toBall(to[1]) - toBall(from[1]);
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  let last = 0;
  const moved = outline.map(([lng, lat]): Point => {
    const b = toBall(lat);
    const east = (lng - from[0]) * RADIANS;
    const [x, y, z] = [Math.cos(b) * Math.cos(east), Math.cos(b) * Math.sin(east), Math.sin(b)];
    let turned = Math.atan2(y, x * cos - z * sin) / RADIANS;
    turned += 360 * Math.round((last - turned) / 360); // Stay next to the last point.
    last = turned;
    return [to[0] + turned, fromBall(Math.asin(Math.max(-1, Math.min(1, x * sin + z * cos))))];
  });
  // An outline that ends up a turn away from its start goes around a pole.
  const goesAround = Math.abs(moved.at(-1)![0] - moved[0]![0]) > 180;
  return goesAround || moved.some(([, lat]) => Math.abs(lat) > 85) ? undefined : moved;
}

/** Add points along the edges of a ring in grid units, because straight lines bend when moved. */
export function addPoints(ring: number[]): number[] {
  const corner = (i: number) => [ring[i % ring.length]!, ring[(i + 1) % ring.length]!] as const;
  const length = (i: number) => {
    const [[ax, ay], [bx, by]] = [corner(i), corner(i + 2)];
    return Math.hypot(bx - ax, by - ay);
  };
  let around = 0;
  for (let i = 0; i < ring.length; i += 2) around += length(i);
  const out: number[] = [];
  for (let i = 0; i < ring.length; i += 2) {
    const [[ax, ay], [bx, by]] = [corner(i), corner(i + 2)];
    const parts = Math.max(1, Math.ceil((length(i) / around) * 400));
    for (let j = 0; j < parts; j++) out.push(ax + ((bx - ax) * j) / parts, ay + ((by - ay) * j) / parts);
  }
  return out;
}
