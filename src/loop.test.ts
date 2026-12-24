import { expect, test } from "vitest";
import { signedArea } from "./count/area";
import { largestLoop } from "./loop";

test("a clean loop is unchanged", () => {
  const square = [0, 0, 4, 0, 4, 4, 0, 4];
  expect(largestLoop(square)).toEqual(square);
});

test("an end that overshoots the start is trimmed", () => {
  // A 10 x 10 loop whose last stroke crosses the first one.
  const drawn = [0, 0, 10, 0, 10, 10, 0, 10, 0, 1, 2, -2];
  expect(Math.abs(signedArea(largestLoop(drawn)))).toBeGreaterThan(98);
  expect(Math.abs(signedArea(largestLoop(drawn)))).toBeLessThanOrEqual(100);
});

test("a figure eight keeps its bigger half", () => {
  const eight = [0, 0, 4, 4, 4, 0, 0, 4, -8, 2];
  const loop = largestLoop(eight);
  expect(Math.abs(signedArea(loop))).toBeCloseTo(20);
});
