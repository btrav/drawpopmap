import { expect, test } from "vitest";
import type { Circle } from "./circle";
import { signedArea } from "./count/area";
import { GRID_SIZE } from "./count/count";
import { readLink, tidyCircle, tidyRing, writeLink } from "./link";
import { largestLoop } from "./loop";

/** A wobbly hand-drawn loop. */
const drawn = (size: number, points: number, x = 5e6, seed = 1) =>
  Array.from({ length: points }, (_, i) => {
    const angle = (i / points) * 2 * Math.PI;
    const reach = size * (1 + 0.2 * Math.sin(3 * angle + seed) + 0.03 * Math.sin(i * seed * 1.7));
    return [x + reach * Math.cos(angle), 6e6 + reach * Math.sin(angle)];
  }).flat();

test("a drawn shape comes back from its link exactly", () => {
  for (const size of [40, 3000, 1e6]) {
    for (let seed = 1; seed <= 20; seed++) {
      const ring = tidyRing(drawn(size, 900, 5e6, seed), size / 150);
      const link = writeLink({ ring }, "abc");
      expect(link.length).toBeLessThan(1500);
      expect(readLink(link)).toEqual({ shape: { ring }, version: "abc" });
    }
  }
});

test("tidying barely changes a shape", () => {
  const line = drawn(3000, 900);
  const ring = tidyRing(line, 20);
  expect(ring.length / 2).toBeLessThanOrEqual(200);
  expect(largestLoop(ring)).toEqual(ring);
  const [before, after] = [signedArea(largestLoop(line)), signedArea(ring)];
  expect(Math.abs(after / before - 1)).toBeLessThan(0.005);
});

test("a shape drawn after scrolling round the globe is moved back", () => {
  const line = drawn(3000, 300);
  const far = line.map((value, i) => (i % 2 ? value : value - 2 * GRID_SIZE));
  expect(tidyRing(far, 16)).toEqual(tidyRing(line, 16));
});

test("circles come back exactly", () => {
  const circle = tidyCircle({ center: [255.0100004, 39.7392358], radius: 7.3, unit: "km" });
  expect(circle.center).toEqual([-104.99, 39.73924]);
  expect(readLink(writeLink({ circle }, "abc"))).toEqual({ shape: { circle }, version: "abc" });
});

test("damaged links are refused", () => {
  const good = writeLink({ ring: tidyRing(drawn(3000, 300), 20) }, "abc");
  const circle = (text: string) => `#c=${text}&v=abc`;
  const huge: Circle = { center: [0, 80], radius: 5000, unit: "miles" };
  for (const bad of [
    "#hello",
    "#s=",
    "#s=AAAA",
    "#s=!!!!&v=abc",
    good.replace("#s=", "#s=_______"),
    `#s=${"A".repeat(3900)}`,
    `#s=${"B".repeat(1e6)}`,
    circle("-105,40"),
    circle("-105,40,10"),
    circle("-105,40,0miles"),
    circle("-105,95,10miles"),
    circle("-905,40,10miles"),
    circle("NaN,40,10miles"),
    writeLink({ circle: huge }, "abc"),
  ]) {
    expect(readLink(bad), bad.slice(0, 40)).toBeUndefined();
  }
});

test("a link cut short never crashes", () => {
  const good = writeLink({ ring: tidyRing(drawn(3000, 300), 20) }, "abc");
  for (let i = 0; i < good.length; i++) expect(() => readLink(good.slice(0, i))).not.toThrow();
});
