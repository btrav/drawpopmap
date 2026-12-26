import { expect, test } from "vitest";
import { circleOutline, type Point } from "./circle";
import { compare } from "./compare";
import { COUNTRIES, US_PLACES } from "./places";

const box = (west: number, south: number, east: number, north: number): Point[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
];
const nowhere = box(-40, 30, -39, 31);

test("US counts are compared with official US counts", () => {
  expect(compare(1_476_088, false, nowhere)).toBe("About as many people as Hawaii (1,455,271).");
  expect(compare(235_000, false, nowhere)).toBe("About as many people as Boise, Idaho (235,684).");
  expect(compare(17_260_000, false, nowhere)).toBe("About twice as many people as Virginia (8,631,393).");
});

test("a place inside the shape is skipped, on any turn of the globe", () => {
  expect(compare(235_000, false, box(-117, 43, -115, 44))).not.toContain("Boise");
  expect(compare(235_000, false, box(243, 43, 245, 44))).not.toContain("Boise");
});

test("estimates and counts above the largest state are compared with countries", () => {
  expect(compare(5_800_000, true, nowhere)).toMatch(/^About as many people as [A-Z][a-z ]+ \(5\.\d million\)\.$/);
  expect(compare(125_000_000, false, nowhere)).toMatch(/Mexico|Japan/);
});

test("very small and very large numbers get no silly line", () => {
  for (const people of [0, 1, 40, 900, 2000]) expect(compare(people, false, nowhere)).toBeUndefined();
  for (const people of [0, 90, 5000]) expect(compare(people, true, nowhere)).toBeUndefined();
  expect(compare(331_449_281, false, nowhere)).toBe("About 1 in 24 people on Earth.");
  expect(compare(7_505_009_980, true, nowhere)).toBe("About 96% of everyone on Earth.");
});

test("nearly every number from a small city to the largest state has a comparison", () => {
  const missing: number[] = [];
  for (let people = 14_000; people < 43_000_000; people *= 1.001) {
    if (!compare(people, false, nowhere)) missing.push(Math.round(people));
  }
  expect(missing.length, String(missing)).toBeLessThan(10); // Of about 8,000.
});

test("places are sorted, named once and complete", () => {
  for (const list of [US_PLACES, COUNTRIES]) {
    const rows = list.trim().split("\n").map((line) => line.split("|"));
    expect(new Set(rows.map(([name]) => name)).size).toBe(rows.length);
    const people = rows.map((row) => Number(row[1]));
    expect(people).toEqual([...people].sort((a, b) => a - b));
    expect(rows.every((row) => row.length === 4 && row.slice(1).every((n) => Number.isFinite(Number(n))))).toBe(true);
  }
});

test("a shape around a city's streets isn't compared with that city", () => {
  // Downtown, from the map, not from the list being tested.
  for (const [name, people, center] of [
    ["San Francisco", 873_965, [-122.42, 37.77]],
    ["New Orleans", 383_997, [-90.07, 29.96]],
    ["Anchorage", 291_247, [-149.89, 61.21]],
    ["Corpus Christi", 317_863, [-97.4, 27.78]],
    ["Honolulu", 350_964, [-157.86, 21.31]],
    ["Seattle", 737_015, [-122.33, 47.61]],
  ] as [string, number, Point][]) {
    expect(compare(people, false, circleOutline({ center, radius: 10, unit: "miles" })!)).not.toContain(name);
  }
});
