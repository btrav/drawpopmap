import { deflateSync, gzipSync } from "node:zlib";
import { tileIdToZxy, zxyToTileId } from "pmtiles";
import { expect, test } from "vitest";
import { GRID_SIZE, ZOOM } from "./count";
import { openData } from "./data";

const planes = (numbers: number[]) =>
  Uint8Array.from([0, 8, 16, 24].flatMap((shift) => numbers.map((n) => (n >>> shift) & 255)));

/** A file of tiles, each with its ID and what is in it. */
const tileFile = (tiles: [id: number, content: string][]) =>
  gzipSync(
    Buffer.concat([
      planes([tiles.length]),
      planes(tiles.map(([id], i) => id - (tiles[i - 1] ?? tiles[0]!)[0])),
      planes(tiles.map(([, content]) => content.length)),
      Buffer.from(tiles.map(([, content]) => content).join("")),
    ]),
  );

const SIZE = GRID_SIZE / 2 ** ZOOM;
const REGIONS = 6;

/** Data with people in the given tiles, each in its own file. */
function open(places: [x: number, y: number, people: number][], change: object = {}) {
  const regions = new Map<number, [key: number, thousandths: number][]>();
  for (const [x, y, people] of places) {
    const region = (y >> (ZOOM - REGIONS)) * 2 ** REGIONS + (x >> (ZOOM - REGIONS));
    regions.set(region, [...(regions.get(region) ?? []), [y * 2 ** ZOOM + x, people * 1000]]);
  }
  const ids = places.map(([x, y]) => zxyToTileId(ZOOM, x, y)).sort((a, b) => a - b);
  const manifest = {
    version: "1",
    regions: {
      folder: "totals",
      zoom: REGIONS,
      unit: 1000,
      keys: [...regions.keys()],
      people: [...regions.values()].map((tiles) => tiles.reduce((sum, [, n]) => sum + n / 1000, 0)),
    },
    tiles: { folder: "tiles", firstIds: deflateSync(planes(ids.map((id, i) => id - (ids[i - 1] ?? 0)))).toString("base64") },
    ...change,
  };
  const files: Record<string, Uint8Array> = { "manifest.json": Buffer.from(JSON.stringify(manifest)) };
  for (const [region, tiles] of regions) {
    tiles.sort(([a], [b]) => a - b);
    const steps = tiles.map(([key], i) => key - (tiles[i - 1]?.[0] ?? 0));
    const head = new Uint8Array(new Uint32Array([ZOOM, tiles.length]).buffer);
    files[`totals/${region}.bin`] = gzipSync(Buffer.concat([head, planes(steps), planes(tiles.map(([, n]) => n))]));
  }
  for (const id of ids) files[`tiles/${id}.bin`] = tileFile([[id, `tile ${id}`]]);
  const asked: string[] = [];
  const data = openData(async (name) => {
    asked.push(name);
    if (!files[name]) throw new Error("offline");
    return new Uint8Array(files[name]);
  });
  return { data, asked, files, ids };
}

const box = (left: number, top: number, right: number, bottom: number) =>
  [left, top, right, top, right, bottom, left, bottom].map((v) => v * SIZE);

test("a tile comes from the file whose IDs include it, and each file is read once", async () => {
  const { data, asked, files, ids } = open([[1100, 1700, 5]]);
  const { loadTile } = await data;
  files[`tiles/${ids[0]}.bin`] = tileFile([[ids[0]!, "one"], [ids[0]! + 1, "next"]]);
  const text = async (x: number, y: number) => {
    const tile = await loadTile(x, y);
    return tile && new TextDecoder().decode(tile);
  };
  const [, x, y] = tileIdToZxy(ids[0]!);
  const [, nextX, nextY] = tileIdToZxy(ids[0]! + 1);
  expect(await Promise.all([text(x, y), text(nextX, nextY), text(0, 0)])).toEqual(["one", "next", undefined]);
  expect(asked).toEqual(["manifest.json", `tiles/${ids[0]}.bin`]);
});

test("a file that failed is asked for again, and a damaged one is refused", async () => {
  const { data, files, ids } = open([[1100, 1700, 5]]);
  const { loadTile } = await data;
  const name = `tiles/${ids[0]}.bin`;
  const good = files[name]!;
  delete files[name];
  await expect(loadTile(1100, 1700)).rejects.toThrow("offline");
  files[name] = gzipSync(Uint8Array.from([9, 0, 0, 0, 1]));
  await expect(loadTile(1100, 1700)).rejects.toThrow("size doesn't match");
  files[name] = good;
  expect(await loadTile(1100, 1700)).toBeDefined();
});

test("a manifest with parts missing is refused", async () => {
  const good = { folder: "totals", zoom: 6, unit: 1000, keys: [1], people: [1] };
  for (const damaged of [{ regions: undefined }, { tiles: [] }, { version: 1 }, { regions: { ...good, people: [] } }]) {
    await expect(open([[1100, 1700, 5]], damaged).data).rejects.toThrow("manifest is damaged");
  }
});

test("totals are only downloaded for regions on the line, and the count is the same as with all", async () => {
  // Regions are 64 tiles across. The shape goes around one and cuts its neighbor.
  const places: [number, number, number][] = [[1090, 1700, 40.5], [1150, 1720, 7], [1160, 1700, 100], [1210, 1700, 9], [3000, 900, 3]];
  const { data, asked } = open(places);
  const { tilesFor } = await data;
  const ring = box(1060.5, 1650.5, 1160.5, 1740.5);
  const found = await tilesFor(ring);
  expect(found.inside).toBeCloseTo(47.5, 9);
  expect(found.cut.map(({ x, y, people }) => [x, y, people])).toEqual([[1160, 1700, 100]]);
  expect(asked.length).toBe(2);
  await tilesFor(ring);
  expect(asked.length).toBe(2);

  const wide = await tilesFor(box(1030.5, 1500.5, 1300.5, 1900.5));
  expect(wide).toEqual({ inside: 156.5, laterInside: 0, cut: [] });
  expect((await tilesFor(box(200.5, 200.5, 300.5, 300.5))).inside).toBe(0);
  expect(asked.length).toBe(2);
});

test("totals that failed to download are asked for again", async () => {
  const { data, files } = open([[1100, 1700, 50]]);
  const { tilesFor } = await data;
  const around = box(1099.5, 1699.5, 1102.5, 1701.5);
  const name = Object.keys(files).find((file) => file.startsWith("totals"))!;
  const good = files[name]!;
  delete files[name];
  await expect(tilesFor(around)).rejects.toThrow("offline");
  files[name] = good;
  expect((await tilesFor(around)).inside).toBe(50);
});
