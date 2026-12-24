import { PMTiles, zxyToTileId, type Source } from "pmtiles";
import type { Grid, LoadTile } from "./count";
import { ParallelSource } from "./source";
import { readTotals } from "./totals";

/** What manifest.json says. File names are relative to it. Tile IDs are PMTiles tile IDs. */
interface Manifest {
  version: string;
  totals: string;
  tiles: { file: string; firstId: number; lastId: number }[];
}

export interface Data {
  /** Changes whenever any of the data does. */
  version: string;
  grid: Grid;
  loadTile: LoadTile;
}

/** Open a set of data files, given ways to read a small file and to read parts of a big one. */
export async function openData(
  readFile: (name: string) => Promise<Uint8Array<ArrayBuffer>>,
  openTiles: (name: string) => Source,
): Promise<Data> {
  const manifest = JSON.parse(new TextDecoder().decode(await readFile("manifest.json"))) as Manifest;
  if (typeof manifest?.version !== "string" || typeof manifest.totals !== "string" || !Array.isArray(manifest.tiles)) {
    throw new Error("The data manifest is damaged");
  }
  const grid = await readTotals(await readFile(manifest.totals));
  const readers = new Map<string, PMTiles>();

  const loadTile = async (x: number, y: number) => {
    const id = zxyToTileId(grid.zoom, x, y);
    const file = manifest.tiles.find((t) => t.firstId <= id && id <= t.lastId)?.file;
    if (file === undefined) throw new Error(`No data file has tile ${x}/${y}`);
    let reader = readers.get(file);
    if (!reader) readers.set(file, (reader = new PMTiles(openTiles(file))));
    try {
      return (await reader.getZxy(grid.zoom, x, y))?.data;
    } catch (error) {
      // A reader remembers a failed download of the file's index for good, so start afresh.
      if (readers.get(file) === reader) readers.delete(file);
      throw error;
    }
  };
  return { version: manifest.version, grid, loadTile };
}

/** Open the data files in a folder on the web. */
export function openDataAt(folder: URL): Promise<Data> {
  const readFile = async (name: string) => {
    // The manifest keeps its name when the data changes, so always ask for the latest one.
    // An old one could list files that are gone.
    const cache = name === "manifest.json" ? "no-cache" : "default";
    const response = await fetch(new URL(name, folder), { cache });
    if (!response.ok) throw new Error(`${name} failed to load (${response.status})`);
    return new Uint8Array(await response.arrayBuffer());
  };
  return openData(readFile, (name) => new ParallelSource(new URL(name, folder).href));
}
