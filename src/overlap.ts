import { sharedArea, signedArea } from "./count/area";
import { GRID_SIZE } from "./count/count";

/** Shapes that share less than this part of the smaller one only touch, as far as anyone can see. */
const TOUCHING = 0.001;

/** Whether two shapes, in grid units, cover some of the same ground, so some people are in both. */
export function overlap(a: number[], b: number[]): boolean {
  // Measure from a corner near both, because small areas far from zero lose digits.
  const x0 = a[0]!;
  const y0 = Math.min(...[...a, ...b].filter((_, i) => i % 2));
  const near = (ring: number[], turn: number) => ring.map((v, i) => (i % 2 ? v - y0 : v - x0 + turn * GRID_SIZE));
  const smaller = Math.min(Math.abs(signedArea(near(a, 0))), Math.abs(signedArea(near(b, 0))));
  const first = near(a, 0);
  // The same place can be a whole world apart after crossing the 180° line.
  return [-1, 0, 1].some((turn) => Math.abs(sharedArea(first, near(b, turn))) > smaller * TOUCHING);
}
