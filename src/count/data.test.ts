import { deflateSync, gzipSync } from "node:zlib";
import { expect, test } from "vitest";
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

/** Data at zoom 1, where the four tiles have PMTiles IDs 1 to 4, going around from the top left. */
function open(files: Record<string, Uint8Array>) {
  const asked: string[] = [];
  const data = openData(async (name) => {
    asked.push(name);
    if (!files[name]) throw new Error("offline");
    return new Uint8Array(files[name]);
  });
  return { data, asked };
}

const manifest = Buffer.from(
  JSON.stringify({
    version: "1",
    totals: "totals.bin",
    tiles: { folder: "tiles", firstIds: deflateSync(planes([1, 2])).toString("base64") },
  }),
);
const totals = gzipSync(new Uint8Array(new Uint32Array([1, 0]).buffer));

test("a tile comes from the file whose IDs include it, and each file is read once", async () => {
  const { data, asked } = open({
    "manifest.json": manifest,
    "totals.bin": totals,
    "tiles/1.bin": tileFile([[1, "one"], [2, ""]]),
    "tiles/3.bin": tileFile([[3, "three"]]),
  });
  const { loadTile } = await data;
  const load = async (x: number, y: number) => {
    const tile = await loadTile(x, y);
    return tile && new TextDecoder().decode(tile);
  };
  expect(await Promise.all([load(0, 0), load(0, 1), load(1, 1), load(1, 0)])).toEqual(["one", "", "three", undefined]);
  expect(asked.slice(2)).toEqual(["tiles/1.bin", "tiles/3.bin"]);
});

test("a file that failed is asked for again, and a damaged one is refused", async () => {
  const files: Record<string, Uint8Array> = { "manifest.json": manifest, "totals.bin": totals };
  const { loadTile } = await open(files).data;
  await expect(loadTile(0, 0)).rejects.toThrow("offline");
  files["tiles/1.bin"] = gzipSync(Uint8Array.from([9, 0, 0, 0, 1]));
  await expect(loadTile(0, 0)).rejects.toThrow("size doesn't match");
  files["tiles/1.bin"] = tileFile([[1, "one"]]);
  expect(await loadTile(0, 0)).toBeDefined();
});

test("a manifest with parts missing is refused", async () => {
  for (const damaged of [{ version: "1" }, { version: "1", totals: "totals.bin", tiles: [] }]) {
    const files = { "manifest.json": Buffer.from(JSON.stringify(damaged)), "totals.bin": totals };
    await expect(open(files).data).rejects.toThrow("manifest is damaged");
  }
});
