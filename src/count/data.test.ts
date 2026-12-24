import { gzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { openData } from "./data";

/** Data at zoom 1, where the four tiles have PMTiles IDs 1 to 4, going around from the top left. */
function open(manifest: object) {
  const opened: string[] = [];
  const data = openData(
    async (name) =>
      new Uint8Array(
        name === "manifest.json"
          ? new TextEncoder().encode(JSON.stringify(manifest))
          : gzipSync(new Uint8Array(new Uint32Array([1, 0]).buffer)),
      ),
    (name) => {
      opened.push(name);
      return { getKey: () => name, getBytes: () => Promise.reject(new Error("offline")) };
    },
  );
  return { data, opened };
}

const manifest = {
  version: "1",
  totals: "totals.abc.bin",
  tiles: [
    { file: "a.pmtiles", firstId: 1, lastId: 2 },
    { file: "b.pmtiles", firstId: 3, lastId: 3 },
  ],
};

test("a tile comes from the file whose IDs include it, and a failed file is opened again", async () => {
  const { data, opened } = open(manifest);
  const { loadTile } = await data;
  await expect(loadTile(0, 0)).rejects.toThrow("offline"); // ID 1
  await expect(loadTile(1, 1)).rejects.toThrow("offline"); // ID 3
  await expect(loadTile(0, 1)).rejects.toThrow("offline"); // ID 2
  expect(opened).toEqual(["a.pmtiles", "b.pmtiles", "a.pmtiles"]);
  await expect(loadTile(1, 0)).rejects.toThrow("No data file has tile 1/0"); // ID 4
});

test("a manifest with parts missing is refused", async () => {
  await expect(open({ version: "1" }).data).rejects.toThrow("manifest is damaged");
});
