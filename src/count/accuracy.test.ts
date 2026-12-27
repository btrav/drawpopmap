/**
 * Counts shapes in Washington, DC and compares them with counts made the slow, exact way by
 * pipeline/truth.py. The files in sample/ are what `package.py 11` writes. After a change to the
 * format of the data, make them again with pipeline/sample.py.
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { countAnywhere, GRID_SIZE, toGrid } from "./count";
import { openData } from "./data";

const read = (name: string) => new Uint8Array(readFileSync(new URL(`sample/${name}`, import.meta.url)));
const data = await openData(async (name) => read(name));
const shapes: { km: number; population: number; ring: number[] }[] = JSON.parse(gunzipSync(read("shapes.json.gz")).toString());

const box = (west: number, south: number, east: number, north: number) => {
  const [left, bottom] = toGrid(west, south);
  const [right, top] = toGrid(east, north);
  return [left, top, right, top, right, bottom, left, bottom];
};
const count = (ring: number[]) => countAnywhere(ring, data);

test("a shape around all of DC gives the official count, and its July 2025 estimate", async () => {
  const { population, low, high, later } = await count(box(-77.2, 38.7, -76.8, 39.1));
  expect([population, low, high].map((people) => Math.round(people * 1000) / 1000)).toEqual([689_545, 689_545, 689_545]);
  expect(later / 693_645).toBeCloseTo(1, 4);
});

test("hand-drawn shapes match exact counts, and the exact count is inside the range", async () => {
  const errors: number[] = [];
  for (const { ring, population: exact } of shapes) {
    const { population, low, high } = await count(ring);
    expect(low).toBeLessThanOrEqual(population);
    expect(high).toBeGreaterThanOrEqual(population);
    expect(exact).toBeGreaterThan(low - 0.5);
    expect(exact).toBeLessThan(high + 0.5);
    // A block may be off by 3 people at most, so tiny shapes can miss by more than 1%.
    expect(Math.abs(population - exact)).toBeLessThan(Math.max(3, exact * 0.01));
    if (exact >= 100) errors.push(Math.abs(population - exact) / exact);
  }
  errors.sort((a, b) => a - b);
  expect(errors.length).toBeGreaterThan(20);
  expect(errors[Math.floor(errors.length / 2)]).toBeLessThan(0.001);
});

test("cutting a shape in two gives parts that add up to the whole", async () => {
  const whole = await count(box(-77.06, 38.88, -76.98, 38.94));
  for (const lng of [-77.05, -77.0201, -77.003]) {
    const parts = await Promise.all([count(box(-77.06, 38.88, lng, 38.94)), count(box(lng, 38.88, -76.98, 38.94))]);
    expect(parts[0]!.population + parts[1]!.population).toBeCloseTo(whole.population, 3);
    expect(parts[0]!.later + parts[1]!.later).toBeCloseTo(whole.later, 3);
  }
});

test("a copy of the world further east gives the same number", async () => {
  const ring = box(-77.06, 38.88, -76.98, 38.94);
  const moved = ring.map((value, i) => (i % 2 ? value : value + GRID_SIZE));
  expect((await count(moved)).population).toBeCloseTo((await count(ring)).population, 6);
});
