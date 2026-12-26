/** Opens a finished data set from disk with the site's own reader, for the scripts that check it. */
import { readFile } from "node:fs/promises";
import { openData, readFirstIds, readTiles, type TileFiles } from "./data";

/** Ways to read a finished data set's files. */
export function localFiles(name: string) {
  const folder = `public/data/${name}/`;
  const read = { bytes: 0 };
  const readLocal = async (file: string) => {
    const data = new Uint8Array(await readFile(folder + file));
    read.bytes += data.length;
    return data;
  };
  return { readFile: readLocal, read };
}

export async function openLocal(name: string) {
  const files = localFiles(name);
  return { ...(await openData(files.readFile)), ...files };
}

/** Read part of a data set's tile files, and give the tiles in each. */
export async function* everyTile(name: string, part = 0, parts = 1) {
  const files = localFiles(name);
  const { tiles } = JSON.parse(new TextDecoder().decode(await files.readFile("manifest.json"))) as { tiles: TileFiles };
  const firstIds = await readFirstIds(tiles);
  const at = (i: number) => Math.floor((firstIds.length * i) / parts);
  for (const [i, first] of [...firstIds.subarray(at(part), at(part + 1))].entries()) {
    const found = await readTiles(await files.readFile(`${tiles.folder}/${first}.bin`), first);
    const next = firstIds[at(part) + i + 1] ?? Infinity;
    // The site looks for a tile in the last file that starts at or before it.
    for (const id of found.keys()) if (id < first || id >= next) throw new Error(`Tile ${id} is in the wrong file`);
    yield* found;
  }
}
