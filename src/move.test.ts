import { expect, test } from "vitest";
import { circleOutline, type Point } from "./circle";
import { toGrid, toOutline } from "./count/count";
import { addPoints, moveOutline } from "./move";

/** Ground area in square meters, adding up thin strips down to the equator on the real Earth. */
function groundArea(outline: Point[]): number {
  const [a, e2] = [6378137, 0.00669437999014];
  const e = Math.sqrt(e2);
  const below = (lat: number) => {
    const s = Math.sin((lat * Math.PI) / 180);
    return ((a * a * (1 - e2)) / 2) * (s / (1 - e2 * s * s) + Math.log((1 + e * s) / (1 - e * s)) / (2 * e));
  };
  let sum = 0;
  outline.forEach(([lng, lat], i) => {
    const [next, nextLat] = outline[(i + 1) % outline.length]!;
    sum += (((next - lng) * Math.PI) / 180) * ((below(lat) + below(nextLat)) / 2);
  });
  return Math.abs(sum);
}

const texasSize = addPoints([[-106, 26], [-94, 26], [-94, 36], [-106, 36]].flatMap(([x, y]) => toGrid(x!, y!)));

test("a moved shape covers the same area on the ground", () => {
  const outline = toOutline(texasSize);
  const before = groundArea(outline);
  for (const to of [[-42, 72], [25, 0], [134, -25], [179, 60]] as Point[]) {
    const moved = moveOutline(outline, [-100, 31], to)!;
    expect(groundArea(moved) / before).toBeCloseTo(1, 3);
    expect(Math.max(...moved.map(([x]) => x)) - Math.min(...moved.map(([x]) => x))).toBeLessThan(90);
  }
});

test("a moved circle is still a circle", () => {
  const circle = { center: [-105, 39] as Point, radius: 300, unit: "km" as const };
  const moved = moveOutline(circleOutline(circle)!, circle.center, [10, 65])!;
  circleOutline({ ...circle, center: [10, 65] })!.forEach(([lng, lat], i) => {
    expect(Math.abs(moved[i]![1] - lat)).toBeLessThan(0.01);
    expect(Math.abs(moved[i]![0] - lng)).toBeLessThan(0.03);
  });
});

test("moving nowhere changes nothing", () => {
  const outline = circleOutline({ center: [2.35, 48.85], radius: 0.1, unit: "km" })!;
  moveOutline(outline, [2.35, 48.85], [2.35, 48.85])!.forEach(([lng, lat], i) => {
    expect(lng).toBeCloseTo(outline[i]![0], 6);
    expect(lat).toBeCloseTo(outline[i]![1], 6);
  });
});

test("a shape can't be moved onto a pole", () => {
  const outline = toOutline(texasSize);
  expect(moveOutline(outline, [-100, 31], [0, 83])).toBeUndefined();
  expect(moveOutline(outline, [-100, 31], [0, 89.9])).toBeUndefined();
});
