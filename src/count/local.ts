/** Opens a finished data set from disk, for the scripts that check it. */
import { open, readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { PMTiles, zxyToTileId } from "pmtiles";

interface Manifest {
  totals: string;
  tiles: { file: string; firstId: number; lastId: number }[];
}

/** Tile totals. See encode_totals in pipeline/package.py for the layout. */
function readTotals(data: Uint8Array) {
  const head = new DataView(data.buffer, data.byteOffset);
  const zoom = head.getUint32(0, true);
  const n = head.getUint32(4, true);
  if (data.length !== 8 + 8 * n) throw new Error("Totals have the wrong length");
  const number = (start: number, i: number) =>
    [3, 2, 1, 0].reduce((sum, plane) => sum * 256 + data[start + plane * n + i]!, 0);
  const keys = new Uint32Array(n);
  const people = new Uint32Array(n);
  const tiles: [number, number, number][] = [];
  for (let i = 0, key = 0; i < n; i++) {
    keys[i] = key += number(8, i);
    people[i] = number(8 + 4 * n, i);
    tiles.push([key % 2 ** zoom, Math.floor(key / 2 ** zoom), people[i]! / 1000]);
  }
  return { zoom, keys, people, tiles };
}

export async function openLocal(name: string) {
  const folder = `public/data/${name}`;
  const manifest: Manifest = JSON.parse(await readFile(`${folder}/manifest.json`, "utf8"));
  const grid = readTotals(gunzipSync(await readFile(`${folder}/${manifest.totals}`)));
  const read = { bytes: 0 };
  const files = await Promise.all(
    manifest.tiles.map(async ({ file, firstId, lastId }) => {
      const handle = await open(`${folder}/${file}`);
      const getBytes = async (offset: number, length: number) => {
        const buffer = new Uint8Array(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        read.bytes += bytesRead;
        return { data: buffer.buffer.slice(0, bytesRead) };
      };
      return { firstId, lastId, tiles: new PMTiles({ getKey: () => file, getBytes }) };
    }),
  );
  const load = async (x: number, y: number) => {
    const id = zxyToTileId(grid.zoom, x, y);
    const file = files.find((f) => f.firstId <= id && id <= f.lastId);
    return (await file?.tiles.getZxy(grid.zoom, x, y))?.data;
  };
  return { grid, files, load, read };
}
