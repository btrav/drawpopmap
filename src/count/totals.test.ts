import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { readTotals } from "./totals";

/** Build a file by hand, one byte plane after another, as the format describes. */
function file(zoom: number, steps: number[], ...people: number[][]): Uint8Array<ArrayBuffer> {
  const bytes: number[] = [];
  for (const v of [zoom, steps.length]) for (let b = 0; b < 4; b++) bytes.push((v >>> (8 * b)) & 255);
  for (const list of [steps, ...people]) {
    for (let b = 0; b < 4; b++) for (const v of list) bytes.push((v >>> (8 * b)) & 255);
  }
  return new Uint8Array(gzipSync(new Uint8Array(bytes)));
}

test("reads tiles and people, including numbers that need all four bytes", async () => {
  const grid = await readTotals(file(12, [5, 1, 9_000_000], [1, 70_000, 4_000_000_000]));
  expect(grid.zoom).toBe(12);
  expect([...grid.keys]).toEqual([5, 6, 9_000_006]);
  expect([...grid.thousandths]).toEqual([1, 70_000, 4_000_000_000]);
});

test("reads the estimate for July 2025 if there is one", async () => {
  expect([...(await readTotals(file(12, [5, 1], [1, 2], [3, 4]))).later!]).toEqual([3, 4]);
  expect((await readTotals(file(12, [5, 1], [1, 2]))).later).toBeUndefined();
});

test("a file without tiles is fine", async () => {
  expect((await readTotals(file(12, [], []))).keys.length).toBe(0);
});

test.each<[string, Uint8Array<ArrayBuffer>, RegExp]>([
  ["not gzip", new TextEncoder().encode("<!doctype html>"), /doesn't unzip/],
  ["cut off", file(12, [1, 2, 3], [1, 2, 3]).slice(0, -12), /doesn't unzip/],
  ["too short", new Uint8Array(gzipSync("abc")), /too short/],
  ["missing a value", file(12, [1, 2], [1]), /size doesn't match/],
  ["repeating a tile", file(12, [1, 0], [1, 1]), /out of order/],
  ["listing a tile outside the world", file(2, [16], [1]), /out of order/],
])("a file %s is refused", async (_, bytes, message) => {
  await expect(readTotals(bytes)).rejects.toThrow(message);
});
