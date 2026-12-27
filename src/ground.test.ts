import { expect, test } from "vitest";
import { boxOutline } from "./box";
import { circleOutline, type Point } from "./circle";
import { areaInWords, areaOf, describeDensity } from "./ground";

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

test("areas are given in the unit asked for", () => {
  const mile = areaOf(circleOutline({ center: [-105, 39.7], radius: 1, unit: "miles" })!);
  expect(areaInWords(mile, "miles")).toBe("3.14 sq mi");
  expect(areaInWords(mile, "km")).toBe("8.14 sq km");
  const small = areaOf(circleOutline({ center: [-105, 39.7], radius: 0.1, unit: "km" })!);
  expect(areaInWords(small, "miles")).toBe("7.76 acres");
  expect(areaInWords(small, "km")).toBe("31,400 sq m");
});

test("density is rounded more for estimates", () => {
  const mile = areaOf(circleOutline({ center: [-105, 39.7], radius: 1, unit: "miles" })!);
  expect(describeDensity(mile, "miles", 31416, false)).toBe("That's 10,000 people per square mile, water included.");
  expect(describeDensity(mile, "km", 12345, true)).toBe("That's 1,500 people per square km, water included.");
  expect(describeDensity(mile, "km", 0, true)).toBe("The area includes water.");
});
