import { zxyToTileId } from "pmtiles";
import { fromBase64, readNumbers, unzip } from "./bytes";
import type { Ring } from "./area";
import { boundsOf, classifyTiles, GRID_SIZE, peopledTiles, ZOOM, type Grid, type LoadTile, type Tiles } from "./count";
import { readOverview, type Place } from "./dots";
import { download } from "./download";
import { readTotals } from "./totals";

/** What manifest.json says. File names are relative to it. See pipeline/package.py. */
interface Manifest {
  version: string;
  regions: Regions;
  /** Roughly where people are, see readOverview. Older data doesn't have it. */
  overview?: string;
  tiles: TileFiles;
}

/**
 * How many people live in each region, which is a tile of the zoom given here. There is a file
 * for each with its totals by smaller tile, named after its key.
 */
interface Regions {
  folder: string;
  zoom: number;
  /** The files' numbers are people times this. */
  unit: number;
  keys: number[];
  people: number[];
  /** The same for July 2025. */
  later?: number[];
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
  /** Find which tiles a ring goes around and which it passes through. */
  tilesFor: (ring: Ring) => Promise<Tiles>;
  /** Load the totals of the regions that a line passes through. */
  gridsOn: (line: Ring) => Promise<Grid[]>;
  /** The totals of every region that a ring may reach. Only for rings a few regions wide. */
  gridsNear: (ring: Ring) => Promise<Grid[]>;
  /** Roughly where everyone in the data lives. */
  overview: () => Promise<Place[]>;
  /** The totals of every region. */
  everyGrid: () => Promise<Grid[]>;
  loadTile: LoadTile;
}

/** Tile files to keep in memory. The next tile wanted is often in the same one. */
const KEPT_FILES = 300;

/** Open a set of data files, given a way to read them. */
export async function openData(readFile: ReadFile): Promise<Data> {
  const { version, regions, tiles, overview } = JSON.parse(new TextDecoder().decode(await readFile("manifest.json"))) as Manifest;
  if (typeof version !== "string" || !Array.isArray(regions?.keys) || regions.keys.length !== regions.people?.length) {
    throw new Error("The data manifest is damaged");
  }
  const firstIds = await readFirstIds(tiles);
  const outer: Grid = {
    zoom: regions.zoom,
    keys: Uint32Array.from(regions.keys),
    thousandths: Float64Array.from(regions.people, (people) => people * 1000),
    later: regions.later && Float64Array.from(regions.later, (people) => people * 1000),
  };
  const grids = new Map<number, Promise<Grid>>();
  const gridOf = (region: number) => {
    let grid = grids.get(region);
    if (!grid) {
      grid = readFile(`${regions.folder}/${region}.bin`).then((file) => readTotals(file, regions.unit));
      grids.set(region, grid);
      grid.catch(() => grids.delete(region)); // Let the next shape try again.
    }
    return grid;
  };
  const load = (places: Iterable<{ x: number; y: number }>) =>
    Promise.all([...places].map(({ x, y }) => gridOf(y * 2 ** regions.zoom + x)));
  let places: Promise<Place[]> | undefined;
  return {
    version,
    async tilesFor(ring) {
      // Regions fully inside need only their sum.
      const around = classifyTiles(ring, outer);
      const parts = (await load(around.cut)).map((grid) => classifyTiles(ring, grid));
      return {
        inside: parts.reduce((sum, { inside }) => sum + inside, around.inside),
        laterInside: parts.reduce((sum, { laterInside }) => sum + laterInside, around.laterInside),
        cut: parts.flatMap(({ cut }) => cut),
      };
    },
    gridsOn: (line) => load(peopledTiles(line, outer).map(([x, y]) => ({ x, y }))),
    gridsNear(ring) {
      const [left, top, right, bottom] = boundsOf(ring).map((v) => Math.floor((v / GRID_SIZE) * 2 ** regions.zoom)) as [number, number, number, number];
      const near = regions.keys
        .map((key) => ({ x: key % 2 ** regions.zoom, y: Math.floor(key / 2 ** regions.zoom) }))
        .filter(({ x, y }) => x >= left && x <= right && y >= top && y <= bottom);
      return load(near);
    },
    async overview() {
      if (!overview) return [];
      places ??= readFile(overview).then(readOverview);
      return places.catch((error: unknown) => {
        places = undefined; // Let the next shape try again.
        throw error;
      });
    },
    everyGrid: () => Promise.all(regions.keys.map(gridOf)),
    loadTile: tileLoader(tiles, firstIds, readFile),
  };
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
export function tileLoader({ folder }: TileFiles, firstIds: Uint32Array, readFile: ReadFile): LoadTile {
  const files = new Map<number, Promise<Map<number, Uint8Array>>>();
  return async (x, y) => {
    const id = zxyToTileId(ZOOM, x, y);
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
