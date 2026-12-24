import { expect, test, vi } from "vitest";
import { TileCache } from "./cache";

const tile = new Uint8Array([1]);

test("a tile is downloaded once, even when asked for again before it arrives", async () => {
  const load = vi.fn(async () => tile);
  const cache = new TileCache(load, 10);
  expect(await Promise.all([cache.get(1, 2), cache.get(1, 2)])).toEqual([tile, tile]);
  expect(load).toHaveBeenCalledTimes(1);
});

test("a failed download is reported, forgotten and tried again", async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(tile);
  const cache = new TileCache(load, 10);
  await expect(cache.get(1, 2)).rejects.toThrow("offline");
  expect(cache.has(1, 2)).toBe(false);
  expect(await cache.get(1, 2)).toBe(tile);
  expect(cache.has(1, 2)).toBe(true);
});

test("the tile unused for longest is dropped first", () => {
  const cache = new TileCache(async () => tile, 2);
  void cache.get(1, 0);
  void cache.get(2, 0);
  void cache.get(1, 0);
  void cache.get(3, 0);
  expect([1, 2, 3].map((x) => cache.has(x, 0))).toEqual([true, false, true]);
});
