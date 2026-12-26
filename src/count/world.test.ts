import { gzipSync, deflateSync } from "node:zlib";
import { expect, test } from "vitest";
import { GRID_SIZE } from "./count";
import { countWorld, openWorld } from "./world";

const SIZE = GRID_SIZE / 2 ** 12;

/** World data with people in the given zoom 12 tiles, all in the same zoom 3 tile, 2/3. */
async function open(tiles: [x: number, y: number, people: number][]) {
  const keys = tiles.map(([x, y]) => y * 4096 + x);
  const numbers = [...keys.map((k, i) => k - (keys[i - 1] ?? 0)), ...tiles.map((t) => t[2] * 10)];
  const planes = [0, 1].flatMap((list) =>
    [0, 8, 16, 24].flatMap((shift) =>
      numbers.slice(list * keys.length, (list + 1) * keys.length).map((v) => (v >>> shift) & 255),
    ),
  );
  const totals = gzipSync(Buffer.concat([new Uint8Array(new Uint32Array([12, keys.length]).buffer), Uint8Array.from(planes)]));
  const bits = new Uint8Array(4 ** 8 / 8);
  for (const [x, y] of tiles) {
    const key = (y >> 4) * 256 + (x >> 4);
    bits[key >> 3]! |= 1 << (key & 7);
  }
  const manifest = {
    version: "1",
    format: "cells",
    indexZoom: 8,
    index: deflateSync(bits).toString("base64"),
    totalsZoom: 3,
    totals: [{ file: "totals-2-3.bin", x: 2, y: 3 }],
    tiles: { folder: "tiles", firstIds: deflateSync(new Uint8Array(4)).toString("base64") },
  };
  const asked: string[] = [];
  let offline = false;
  const world = await openWorld(
    async (name) => {
      asked.push(name);
      if (offline) throw new Error("offline");
      return new Uint8Array(name === "manifest.json" ? Buffer.from(JSON.stringify(manifest)) : totals);
    },
  );
  return { world, asked, goOffline: (value: boolean) => (offline = value) };
}

const box = (left: number, top: number, right: number, bottom: number) =>
  [left, top, right, top, right, bottom, left, bottom].map((v) => v * SIZE);

test("totals are only downloaded for shapes that come near anyone in the grid", async () => {
  const { world, asked } = await open([[1100, 1700, 123.4], [1101, 1700, 6_000_000]]);
  expect((await countWorld(box(1200.5, 1600.5, 1300.5, 1650.5), world)).population).toBe(0);
  expect(asked).toEqual(["manifest.json"]);
  const around = box(1099.5, 1699.5, 1102.5, 1701.5);
  expect((await countWorld(around, world)).population).toBeCloseTo(6_000_123.4, 6);
  await countWorld(around, world);
  expect(asked).toEqual(["manifest.json", "totals-2-3.bin"]);
});

test("a failed download is tried again for the next shape", async () => {
  const { world, goOffline } = await open([[1100, 1700, 50]]);
  const around = box(1099.5, 1699.5, 1102.5, 1701.5);
  goOffline(true);
  await expect(countWorld(around, world)).rejects.toThrow("offline");
  goOffline(false);
  expect((await countWorld(around, world)).population).toBe(50);
});

test("tiles past the limit are counted by area, unless the busiest have nobody inside", async () => {
  const { world } = await open([[1100, 1700, 100], [1102, 1700, 900]]);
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
