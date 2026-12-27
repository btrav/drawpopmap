import { expect, test } from "vitest";
import { boxOutline } from "./box";
import { circleOutline, type Point } from "./circle";
import { areaOf, describeArea } from "./ground";

test("a circle covers the same ground anywhere", () => {
  for (const lat of [0, 39.74, -45, 70]) {
    const outline = circleOutline({ center: [-105, lat], radius: 10, unit: "km" })!;
    // A circle on the round Earth is a hair smaller than a flat one, and 360 corners cut off 0.005%.
    expect(areaOf(outline) / (Math.PI * 1e8)).toBeCloseTo(1, 3);
  }
});

test("shapes across the 180 degree line and either way round have the same area", () => {
  const outline = boxOutline({ center: [179.9, -17], width: 300, height: 200, unit: "km" })!;
  const there = areaOf(boxOutline({ center: [20, -17], width: 300, height: 200, unit: "km" })!);
  expect(areaOf(outline) / there).toBeCloseTo(1, 6);
  expect(areaOf([...outline].reverse())).toBeCloseTo(areaOf(outline), 0);
});

test("Colorado has the area that the projection library gives it", () => {
  const colorado: Point[] = [[-109.05, 37], [-102.05, 37], [-102.05, 41], [-109.05, 41]];
  expect(areaOf(colorado) / 1e6).toBeCloseTo(269_216.89, 1);
});

test("words fit the unit, the size and how sure the number is", () => {
  const outline = circleOutline({ center: [-105, 39.7], radius: 1, unit: "miles" })!;
  expect(describeArea(areaOf(outline), "miles", 31416, false)).toBe("The area is 3.14 square miles, water included. That's 10,000 people per square mile.");
  expect(describeArea(areaOf(outline), "km", 12345, true)).toBe("The area is 8.14 square km, water included. That's 1,500 people per square km.");
  expect(describeArea(areaOf(outline), "km", 0, true)).toBe("The area is 8.14 square km, water included.");
  const small = circleOutline({ center: [-105, 39.7], radius: 0.1, unit: "km" })!;
  expect(describeArea(areaOf(small), "km", 0, false)).toContain("31,400 square meters");
  expect(describeArea(areaOf(small), "miles", 0, false)).toContain("7.76 acres");
});
