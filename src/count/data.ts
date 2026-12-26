import { zxyToTileId } from "pmtiles";
import { fromBase64, readNumbers, unzip } from "./bytes";
import type { Grid, LoadTile } from "./count";
import { download } from "./download";
import { readTotals } from "./totals";

/** What manifest.json says. File names are relative to it. */
interface Manifest {
  version: string;
  totals: string;
  tiles: TileFiles;
}

/**
 * Tiles come in small files of neighbors, so that any plain web host can serve them. Each file
 * has the tiles from one PMTiles tile ID up to the next file's, and is named after its first.
 */
export interface TileFiles {
  folder: string;
  /** The steps from each file's first ID to the next, as compressed numbers. */
  firstIds: string;
}

export type ReadFile = (name: string) => Promise<Uint8Array<ArrayBuffer>>;

export interface Data {
  /** Changes whenever any of the data does. */
  version: string;
  grid: Grid;
  loadTile: LoadTile;
}

/** Tile files to keep in memory. The next tile wanted is often in the same one. */
const KEPT_FILES = 100;

/** Open a set of data files, given a way to read them. */
export async function openData(readFile: ReadFile): Promise<Data> {
  const manifest = JSON.parse(new TextDecoder().decode(await readFile("manifest.json"))) as Manifest;
  if (typeof manifest?.version !== "string" || typeof manifest.totals !== "string") {
    throw new Error("The data manifest is damaged");
  }
  const [firstIds, grid] = await Promise.all([
    readFirstIds(manifest.tiles),
    readFile(manifest.totals).then((file) => readTotals(file)),
  ]);
  return { version: manifest.version, grid, loadTile: tileLoader(manifest.tiles, firstIds, grid.zoom, readFile) };
}

/** The first tile ID in each tile file, in rising order. */
export async function readFirstIds(tiles: TileFiles): Promise<Uint32Array> {
  if (typeof tiles?.folder !== "string" || typeof tiles.firstIds !== "string") {
    throw new Error("The data manifest is damaged");
  }
  const bytes = await unzip(fromBase64(tiles.firstIds), "The data manifest", "deflate");
  const ids = readNumbers(bytes, 0, bytes.length / 4);
  for (let i = 1; i < ids.length; i++) ids[i]! += ids[i - 1]!;
  return ids;
}

/** A way to load any tile. Gives nothing for a tile that isn't in the data. */
export function tileLoader({ folder }: TileFiles, firstIds: Uint32Array, zoom: number, readFile: ReadFile): LoadTile {
  const files = new Map<number, Promise<Map<number, Uint8Array>>>();
  return async (x, y) => {
    const id = zxyToTileId(zoom, x, y);
    const next = firstIds.findIndex((firstId) => firstId > id);
    const first = firstIds[(next < 0 ? firstIds.length : next) - 1];
    if (first === undefined) return undefined;
    let file = files.get(first);
    files.delete(first); // Put it back as the newest.
    file ??= readFile(`${folder}/${first}.bin`).then((zipped) => readTiles(zipped, first));
    files.set(first, file);
    if (files.size > KEPT_FILES) files.delete(files.keys().next().value!);
    try {
      return (await file).get(id);
    } catch (error) {
      if (files.get(first) === file) files.delete(first); // Let the next shape try again.
      throw error;
    }
  };
}

/** The tiles in a file, by ID. See write_packs in pipeline/package.py for the layout. */
export async function readTiles(zipped: Uint8Array<ArrayBuffer>, first: number): Promise<Map<number, Uint8Array>> {
  const bytes = await unzip(zipped, "A tile file");
  const n = bytes.length < 4 ? 0 : new DataView(bytes.buffer).getUint32(0, true);
  let at = 4 + 8 * n;
  const tiles = new Map<number, Uint8Array>();
  if (at <= bytes.length) {
    const steps = readNumbers(bytes, 4, n);
    const sizes = readNumbers(bytes, 4 + 4 * n, n);
    let id = first;
    for (let i = 0; i < n; i++) {
      id += steps[i]!;
      tiles.set(id, bytes.subarray(at, (at += sizes[i]!)));
    }
  }
  if (!n || at !== bytes.length) throw new Error("A tile file is damaged: its size doesn't match its contents");
  return tiles;
}

/** Open the data files in a folder on the web. */
export function openDataAt(folder: URL): Promise<Data> {
  return openData(webFiles(folder));
}

/** A way to read the files in a folder on the web. */
export function webFiles(folder: URL): ReadFile {
  return (name) => {
    // The manifest keeps its name when the data changes, so always ask for the latest one.
    // An old one could list files that are gone.
    const cache = name === "manifest.json" ? "no-cache" : "default";
    return download(new URL(name, folder).href, { cache });
  };
}
