import { expect, test } from "vitest";
import { circleOutline, type Point } from "./circle";
import { GRID_SIZE, toGrid } from "./count/count";
import { overlap } from "./overlap";

const circle = (center: Point, radius: number) =>
  circleOutline({ center, radius, unit: "km" })!.flatMap(([lng, lat]) => toGrid(lng, lat));
const backwards = (ring: number[]) =>
  Array.from({ length: ring.length / 2 }, (_, i) => ring.slice(ring.length - 2 - i * 2, ring.length - i * 2)).flat();

test("shapes that share ground overlap, whichever way they were drawn", () => {
  const denver = circle([-104.99, 39.74], 10);
  for (const [other, expected] of [
    [circle([-104.9, 39.74], 10), true],
    [circle([-104.99, 39.74], 1), true], // Entirely inside.
    [denver, true],
    [circle([-104.5, 39.74], 10), false],
    [circle([139.76, 35.68], 10), false],
  ] as const) {
    expect(overlap(denver, other)).toBe(expected);
    expect(overlap(other, denver)).toBe(expected);
    expect(overlap(denver, backwards(other))).toBe(expected);
  }
});

test("shapes that only touch don't overlap", () => {
  const square = (x: number) => [x, 5e6, x + 100, 5e6, x + 100, 5e6 + 100, x, 5e6 + 100];
  expect(overlap(square(5e6), square(5e6 + 100))).toBe(false);
  expect(overlap(square(5e6), square(5e6 + 99))).toBe(true);
});

test("the smallest circles are told apart", () => {
  expect(overlap(circle([170, 60], 0.1), circle([170.0037, 60], 0.1))).toBe(false);
  expect(overlap(circle([170, 60], 0.1), circle([170.003, 60], 0.1))).toBe(true);
});

test("shapes overlap across the 180 degree line", () => {
  const fiji = circle([179.9, -17], 50);
  expect(overlap(fiji, circle([-179.9, -17], 50))).toBe(true);
  expect(overlap(fiji, fiji.map((v, i) => (i % 2 ? v : v - GRID_SIZE)))).toBe(true);
});
