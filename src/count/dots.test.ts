import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { GRID_SIZE, toGrid } from "./count";
import { findDots, readOverview, type Place } from "./dots";

const TILE = GRID_SIZE / 2 ** 12;
const box = (left: number, top: number, right: number, bottom: number) =>
  [left, top, right, top, right, bottom, left, bottom].map((v) => v * TILE);

/** A set with people in the middle of the given zoom 12 tiles. */
const set = (tiles: [x: number, y: number, people: number][], overview: Place[] = []) => ({
  gridsNear: async () => [
    {
      zoom: 12,
      keys: Uint32Array.from(tiles, ([x, y]) => y * 2 ** 12 + x),
      thousandths: Float64Array.from(tiles, ([, , people]) => people * 1000),
    },
  ],
  overview: async () => overview,
});

test("a dot is where its people are, and people outside the shape get none", async () => {
  const data = set([[1000, 1500, 30], [1001, 1500, 10], [1020, 1500, 5], [1200, 1500, 99]]);
  // 100 tiles wide, so a dot stands for 4 by 4 tiles.
  const { zoom, dots } = await findDots(box(999, 1450, 1099, 1550), [data]);
  expect(zoom).toBe(10);
  expect(dots.map(({ people }) => people)).toEqual([40, 5]);
  const [x, y] = toGrid(...dots[0]!.at);
  expect(x / TILE).toBeCloseTo(1000.75, 6); // Nearer to the 30.
  expect(y / TILE).toBeCloseTo(1500.5, 6);
});

test("small shapes get no dots, and wide ones use the overview", async () => {
  const data = set([[1000, 1500, 30]], [{ x: 1500 * TILE, y: 1500 * TILE, people: 7 }]);
  expect((await findDots(box(998, 1498, 1003, 1503), [data])).dots).toEqual([]);
  const { zoom, dots } = await findDots(box(900, 1000, 2100, 2000), [data, data]);
  expect(zoom).toBe(6);
  expect(dots.map(({ people }) => people)).toEqual([14]);
});

test("dots stay with a shape across the edge of the world", async () => {
  const data = set([[4090, 2000, 5], [6, 2000, 8]]);
  const { dots } = await findDots(box(4080, 1990, 4110, 2010), [data]);
  expect(dots.map(({ at, people }) => [Math.floor(at[0]), people])).toEqual([[179, 5], [180, 8]]);
});

test("an overview file gives places and people, and a damaged one is refused", async () => {
  // Two tiles next to each other in row 200 of 512: the steps come as planes of bytes.
  const file = (...end: number[]) => {
    const steps = new Uint8Array(new Uint32Array([200 * 512 + 100, 1]).buffer);
    const planes = [0, 4, 1, 5, 2, 6, 3, 7].map((i) => steps[i]!);
    return new Uint8Array(gzipSync(new Uint8Array([2, 0, 0, 0, ...planes, ...end])));
  };
  const places = await readOverview(file(80, 0, 0x08, 0xf0));
  expect(places.map(({ people }) => people)).toEqual([1024, 1]);
  expect(places.map(({ x, y }) => [x / TILE / 8, y / TILE / 8])).toEqual([
    [100 + 0.5 / 16, 200 + 8.5 / 16],
    [101 + 15.5 / 16, 200 + 0.5 / 16],
  ]);
  await expect(readOverview(file(80, 0, 0x08))).rejects.toThrow("damaged");
});
