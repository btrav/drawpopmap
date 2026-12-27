import { expect, test } from "vitest";
import type { Ring } from "./area";
import { classifyTiles, GRID_SIZE, ZOOM, type Grid } from "./count";
import { countWorld } from "./world";

const SIZE = GRID_SIZE / 2 ** 12;

/** World data with people in the given zoom 12 tiles. */
function open(tiles: [x: number, y: number, people: number][]) {
  const grid: Grid = {
    zoom: ZOOM,
    keys: Uint32Array.from(tiles, ([x, y]) => y * 2 ** ZOOM + x),
    thousandths: Float64Array.from(tiles, ([, , people]) => people * 1000),
  };
  return { tilesFor: async (ring: Ring) => classifyTiles(ring, grid) };
}

const box = (left: number, top: number, right: number, bottom: number) =>
  [left, top, right, top, right, bottom, left, bottom].map((v) => v * SIZE);

test("tiles past the limit are counted by area, unless the busiest have nobody inside", async () => {
  const world = open([[1100, 1700, 100], [1102, 1700, 900]]);
  // One square of 90 people, in the top left of whichever tile is asked for.
  const right = box(1100.5, 1699.5, 1102.5, 1701.5);
  const at = (corner: number) => {
    // The grid square nearest that corner of tile 1102/1700, found from its place on the map.
    const y = ((1700 + corner) * SIZE) / GRID_SIZE;
    const sinLat = Math.tanh(Math.PI * (1 - 2 * y));
    let theta = Math.asin(sinLat);
    for (let i = 0; i < 50; i++) theta -= (2 * theta + Math.sin(2 * theta) - Math.PI * sinLat) / (2 + 2 * Math.cos(2 * theta));
    const row = Math.floor((9e6 - Math.SQRT2 * 6378137 * Math.sin(theta)) / 100);
    const turn = ((1102 + corner) * SIZE) / GRID_SIZE - 0.5;
    const column = Math.floor((turn * 4 * Math.SQRT2 * 6378137 * Math.cos(theta) + 18_041_000) / 100);
    const varint = (n: number): number[] => (n > 127 ? [(n % 128) + 128, ...varint(Math.floor(n / 128))] : [n]);
    return Uint8Array.from([row, column, 1, 1, 0, 900].flatMap(varint));
  };
  const near = { ...world, loadTile: async () => at(0.1) }; // Inside the shape.
  const far = { ...world, loadTile: async () => at(0.9) }; // Outside it.
  expect((await countWorld(right, near, 1)).population).toBeCloseTo(90 + 50, 6);
  expect((await countWorld(right, far, 1)).population).toBe(0);
});
