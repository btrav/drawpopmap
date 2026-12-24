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

test("skipping edges that are far apart doesn't miss a crossing", () => {
  // Whether each edge has the other's ends on both sides of it.
  const crosses = (r: number[], i: number, j: number) => {
    const at = (k: number) => [r[(k * 2) % r.length]!, r[(k * 2 + 1) % r.length]!] as const;
    const side = (a: readonly number[], b: readonly number[], c: readonly number[]) =>
      Math.sign((b[0]! - a[0]!) * (c[1]! - a[1]!) - (b[1]! - a[1]!) * (c[0]! - a[0]!));
    const [a, b, c, d] = [at(i), at(i + 1), at(j), at(j + 1)];
    return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
  };
  for (let seed = 1; seed <= 100; seed++) {
    // A scribble that wanders around the origin and crosses itself many times.
    const scribble = Array.from({ length: 60 }, (_, i) => [
      Math.cos(i * 0.4) * (50 + 40 * Math.sin(i * seed * 1.7)),
      Math.sin(i * 0.4) * (50 + 40 * Math.cos(i * seed * 2.3)),
    ]).flat();
    const loop = largestLoop(scribble);
    const n = loop.length / 2;
    const missed = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (crosses(loop, i, j)) missed.push([i, j]);
      }
    }
    expect(missed).toEqual([]);
  }
});
