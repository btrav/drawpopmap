import { expect, test } from "vitest";
import { MIN_RADIUS, type Circle } from "./circle";
import { signedArea } from "./count/area";
import { GRID_SIZE, isWiderThanWorld } from "./count/count";
import { MAX_NAME, readLink, tidyRing, tidySized, writeLink } from "./link";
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
      const link = writeLink([{ ring }], "abc");
      expect(link.length).toBeLessThan(1500);
      expect(readLink(link)).toMatchObject({ shapes: [{ ring }], version: "abc" });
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

const tidied = (circle: Circle) => (tidySized({ circle }) as { circle: Circle }).circle;

test("circles come back exactly", () => {
  const circle = tidied({ center: [255.0100004, 39.7392358], radius: 7.3, unit: "km" });
  expect(circle.center).toEqual([-104.99, 39.73924]);
  expect(readLink(writeLink([{ circle }], "abc"))).toMatchObject({ shapes: [{ circle }], version: "abc" });
});

test("damaged links are refused", () => {
  const good = writeLink([{ ring: tidyRing(drawn(3000, 300), 20) }], "abc");
  const circle = (text: string) => `#c=${text}&v=abc`;
  const huge: Circle = { center: [0, 80], radius: 5000, unit: "miles" };
  for (const bad of [
    "#hello",
    "#s=",
    "#s=AAAA",
    "#s=!!!!&v=abc",
    good.replace("#s=", "#s=_______"),
    `#s=${"A".repeat(7900)}`,
    `#s=${"B".repeat(1e6)}`,
    circle("-105,40"),
    circle("-105,40,10"),
    circle("-105,40,0miles"),
    circle("-105,40,0.009miles"),
    circle("-105,95,10miles"),
    circle("-905,40,10miles"),
    circle("NaN,40,10miles"),
    writeLink([{ circle: huge }], "abc"),
  ]) {
    expect(readLink(bad), bad.slice(0, 40)).toBeUndefined();
  }
});

test("a link cut short never crashes", () => {
  const good = writeLink([{ ring: tidyRing(drawn(3000, 300), 20) }], "abc");
  for (let i = 0; i < good.length; i++) expect(() => readLink(good.slice(0, i))).not.toThrow();
});

test("every circle that can be dragged or typed opens from its link", () => {
  for (const unit of ["miles", "km"] as const) {
    for (const radius of [MIN_RADIUS, 0.03, 0.1, 0.42, 7.3, 128, 3300]) {
      const circle = tidied({ center: [179.99999, 35.6812345], radius, unit });
      expect(readLink(writeLink([{ circle }], "abc"))?.shapes[0], `${radius} ${unit}`).toEqual({ circle });
    }
  }
});

test("shapes up to the width of the world open from their links, wherever they were drawn", () => {
  for (const x of [-3 * GRID_SIZE, 10, GRID_SIZE - 10, 2.5 * GRID_SIZE]) {
    const [w, h] = [GRID_SIZE - 1000, 6e6];
    const ring = tidyRing([x, 5e6, x + w, 5e6, x + w, 5e6 + h, x, 5e6 + h], 40_000);
    expect(isWiderThanWorld(ring)).toBe(false);
    expect(readLink(writeLink([{ ring }], "abc"))?.shapes[0]).toEqual({ ring });
  }
  expect(isWiderThanWorld([0, 0, GRID_SIZE * 1.6, 0, GRID_SIZE, 5e6])).toBe(true);
});

test("several shapes come back in order", () => {
  const ring = tidyRing(drawn(3000, 300), 20);
  const circle: Circle = { center: [139.76, 35.68], radius: 10, unit: "km" };
  const shapes = [{ circle }, { ring }, { circle: { ...circle, radius: 5 } }, { ring }];
  const link = writeLink(shapes, "abc");
  expect(readLink(link)).toMatchObject({ shapes, version: "abc" });
  expect(readLink(writeLink([...shapes, { circle }], "abc")), "too many").toBeUndefined();
  expect(readLink(link.replace("10km", "10")), "one is damaged").toBeUndefined();
});

test("links made before shapes could be compared still work", () => {
  const circle = { center: [-104.99, 39.74], radius: 10, unit: "miles" };
  expect(readLink("#c=-104.99,39.74,10miles&v=6db3d52f8b")).toMatchObject({ shapes: [{ circle }], version: "6db3d52f8b" });
});

test("the longest drawn shapes still fit four to a link", () => {
  const jagged = Array.from({ length: 200 }, (_, i) => {
    const angle = (i / 200) * 2 * Math.PI;
    const reach = i % 2 ? 1e6 : 9e5;
    return [Math.round(5e6 + reach * Math.cos(angle)), Math.round(6e6 + reach * Math.sin(angle))];
  }).flat();
  const shapes = Array.from({ length: 4 }, () => ({ ring: jagged }));
  const names = shapes.map(() => "東".repeat(MAX_NAME));
  const found = readLink(writeLink(shapes, "6db3d52f8b-6a5ab34a0f", names));
  expect(found).toMatchObject({ shapes, names });
});

test("names stay with their shapes, as short plain text", () => {
  const circle: Circle = { center: [139.76, 35.68], radius: 10, unit: "km" };
  const names = [undefined, "Mum & Dad's, 100% #1"];
  expect(readLink(writeLink([{ circle }, { circle }], "abc", names))?.names).toEqual(names);
  const messy = `#n=early&c=0,0,1km&n=${encodeURIComponent("  a\n\u202eb" + "c".repeat(99))}&v=abc`;
  expect(readLink(messy)?.names).toEqual(["a b" + "c".repeat(MAX_NAME - 3)]);
});

test("a link made before the data was repacked still names the same data", () => {
  const link = "#c=-105,39.7,10km&v=6db3d52f8b-6a5ab34a0f";
  expect(readLink(link)?.version).toBe("6db3d52f8b-726d814db5");
});

test("boxes come back exactly, and damaged ones are refused", () => {
  const shape = tidySized({ box: { center: [255.0100004, 39.7392358], width: 7.3, height: 0.42, unit: "km" } });
  const link = writeLink([shape], "abc", ["Downtown"]);
  expect(link).toBe("#r=-104.99,39.73924,7.3x0.42km&n=Downtown&v=abc");
  expect(readLink(link)).toMatchObject({ shapes: [shape], names: ["Downtown"] });
  for (const text of ["-105,40,3km", "-105,40,3x0km", "-105,40,3x5", "-105,84.9,3x500km", "-105,40,x5km", "-105,40,3x5x7km"]) {
    expect(readLink(`#r=${text}&v=abc`), text).toBeUndefined();
  }
  expect(readLink("#c=-105,40,3x5km&v=abc")).toBeUndefined();
});

test("a link remembers whether to show the area", () => {
  const circle = { circle: { center: [-105, 39.7] as [number, number], radius: 5, unit: "km" as const } };
  expect(readLink(writeLink([circle], "abc", [], true))).toMatchObject({ showArea: true, version: "abc" });
  expect(readLink(writeLink([circle], "abc"))).toMatchObject({ showArea: false });
});
