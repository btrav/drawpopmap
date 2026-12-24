import { expect, test } from "vitest";
import { clipToSquare, contains, sharedArea, signedArea } from "./area";

const square = (x: number, y: number, s: number) => [x, y, x + s, y, x + s, y + s, x, y + s];
const reversed = (r: number[]) => r.map((_, i) => r[r.length - 2 - (i - (i % 2)) + (i % 2)]!);

test("overlapping, touching and separate squares", () => {
  expect(sharedArea(square(0, 0, 4), square(2, 2, 4))).toBeCloseTo(4);
  expect(sharedArea(square(0, 0, 4), square(4, 0, 4))).toBeCloseTo(0);
  expect(sharedArea(square(0, 0, 4), square(9, 9, 4))).toBeCloseTo(0);
  expect(sharedArea(square(0, 0, 4), square(0, 0, 4))).toBeCloseTo(16);
});

test("direction flips the sign, which is how holes are subtracted", () => {
  expect(sharedArea(reversed(square(0, 0, 4)), square(2, 2, 4))).toBeCloseTo(-4);
});

test("edges that cross at an angle", () => {
  const diamond = [2, 0, 4, 2, 2, 4, 0, 2];
  expect(sharedArea(diamond, square(0, 0, 4))).toBeCloseTo(8);
  expect(sharedArea(diamond, square(0, 0, 2))).toBeCloseTo(2);
});

test("clipping keeps the right area when a shape is cut into separate parts", () => {
  const u = [0, 0, 6, 0, 6, 6, 4, 6, 4, 2, 2, 2, 2, 6, 0, 6];
  expect(Math.abs(signedArea(clipToSquare(u, 0, 3, 6)))).toBeCloseTo(12);
});

test("contains", () => {
  expect(contains(square(0, 0, 4), 1, 1)).toBe(true);
  expect(contains(square(0, 0, 4), 5, 1)).toBe(false);
});
