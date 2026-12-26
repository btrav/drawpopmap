import { expect, test } from "vitest";
import { boxBetween, boxOutline, type Box } from "./box";
import { circleOutline, type Point } from "./circle";

test("a box is as wide and high as it says", () => {
  // Circles are exact, so the middles of the sides must be on circles of half the width and height.
  for (const lat of [0, 39.7, -65]) {
    const center: Point = [10, lat];
    const [[left, top], [right], , [, bottom]] = boxOutline({ center, width: 60, height: 200, unit: "km" })! as [Point, Point, Point, Point];
    const narrow = circleOutline({ center, radius: 30, unit: "km" })!;
    const tall = circleOutline({ center, radius: 100, unit: "km" })!;
    expect(right).toBeCloseTo(narrow[90]![0], 4);
    expect(left).toBeCloseTo(narrow[270]![0], 4);
    expect(top).toBeCloseTo(tall[0]![1], 5);
    expect(bottom).toBeCloseTo(tall[180]![1], 5);
  }
});

test("dragging keeps the first corner in place, whichever way it goes", () => {
  const corner: Point = [-105, 40];
  for (const [x, y] of [[1, 0.5], [-1, 0.5], [1, -0.5], [-1, -0.5]] as const) {
    const box = boxBetween(corner, [corner[0] + x, corner[1] + y], "miles");
    const near = boxOutline(box)!.some(([lng, lat]) => Math.abs(lng - corner[0]) < 1e-6 && Math.abs(lat - corner[1]) < 1e-6);
    expect(near).toBe(true);
    expect(box.width).toBeCloseTo(52.9, 0);
    expect(box.height).toBeCloseTo(34.5, 0);
  }
});

test("a box that is nearly square becomes one, and others only when asked", () => {
  const near = boxBetween([0, 0], [1, 1.03], "km");
  expect(near.width).toBe(near.height);
  const far = boxBetween([0, 0], [1, 1.2], "km");
  expect(far.width).not.toBe(far.height);
  const asked = boxBetween([0, 0], [1, 3], "km", true);
  expect(asked.width).toBe(asked.height);
});

test("a box covers the same ground wherever it is", () => {
  const areaAt = (lat: number) => {
    const [[left, top], [right], , [, bottom]] = boxOutline({ center: [0, lat], width: 900, height: 600, unit: "km" })! as [Point, Point, Point, Point];
    const e = 0.0818191908426;
    const q = (d: number) => {
      const s = Math.sin((d * Math.PI) / 180);
      return s / (1 - e * e * s * s) + Math.atanh(e * s) / e;
    };
    return (right - left) * (q(top) - q(bottom));
  };
  for (const lat of [-60, 25, 48, 72]) expect(areaAt(lat) / areaAt(0)).toBeCloseTo(1, 3);
});

test("a box that doesn't fit on the map is refused", () => {
  const box: Box = { center: [0, 80], width: 10, height: 10, unit: "km" };
  expect(boxOutline(box)).toHaveLength(4);
  expect(boxOutline({ ...box, height: 2000 })).toBeUndefined();
  expect(boxOutline({ ...box, width: 7000 })).toBeUndefined();
});
