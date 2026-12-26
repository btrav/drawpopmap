import { clipToSquare, contains, sharedArea, signedArea, type Ring } from "./area";
import { readCells } from "./cells";
import {
  byPeople,
  classifyTiles,
  GRID_SIZE,
  lineTouchesBox,
  ringInTile,
  ringPerWorld,
  type CutTile,
  type Grid,
  type LoadTile,
} from "./count";
import { tileLoader, webFiles, type OpenTiles, type ReadFile, type TileFile } from "./data";
import { readTotals } from "./totals";

/** What the world's manifest.json says. See pipeline/world.py, which writes it. */
interface Manifest {
  version: string;
  format: "cells";
  /** Which zoom `indexZoom` tiles have anyone in them, one bit each, compressed. */
  index: string;
  indexZoom: number;
  /** Totals come in a file for each zoom `totalsZoom` tile of the world. */
  totals: { file: string; x: number; y: number }[];
  totalsZoom: number;
  tiles: TileFile[];
}

export interface World {
  version: string;
  /** Load the totals for the parts of the world that a ring touches and that have people. */
  gridsFor: (ring: Ring) => Promise<Grid[]>;
  loadTile: LoadTile;
}

export interface WorldCount {
  population: number;
  tilesLoaded: number;
  tilesApproximated: number;
}

const ZOOM = 12;
const TOTALS_UNIT = 10;

/** Open the world population grid. It leaves out the US, which has its own data. */
export async function openWorld(readFile: ReadFile, openTiles: OpenTiles): Promise<World> {
  const manifest = JSON.parse(new TextDecoder().decode(await readFile("manifest.json"))) as Manifest;
  if (manifest?.format !== "cells" || !Array.isArray(manifest.totals) || !Array.isArray(manifest.tiles)) {
    throw new Error("The world data manifest is damaged");
  }
  const { indexZoom, totalsZoom } = manifest;
  const zipped = Uint8Array.from(atob(manifest.index), (c) => c.charCodeAt(0));
  const unzipped = new Blob([zipped]).stream().pipeThrough(new DecompressionStream("deflate"));
  const bits = new Uint8Array(await new Response(unzipped).arrayBuffer());
  if (bits.length !== 4 ** indexZoom / 8) throw new Error("The world data manifest is damaged");

  // Split the index the same way as the totals, to see which totals a ring needs.
  const parts = manifest.totals.map(({ file, x, y }) => {
    const across = 2 ** (indexZoom - totalsZoom);
    const keys: number[] = [];
    for (let row = y * across; row < (y + 1) * across; row++) {
      for (let column = x * across; column < (x + 1) * across; column++) {
        const key = row * 2 ** indexZoom + column;
        if ((bits[key >> 3]! >> (key & 7)) & 1) keys.push(key);
      }
    }
    const index: Grid = {
      zoom: indexZoom,
      keys: Uint32Array.from(keys),
      thousandths: new Uint32Array(keys.length).fill(1),
    };
    return { file, index, grid: undefined as Promise<Grid> | undefined };
  });

  const gridsFor = (ring: Ring) => {
    const needed = parts.filter(({ index }) => {
      const { inside, cut } = classifyTiles(ring, index);
      return inside > 0 || cut.length > 0;
    });
    return Promise.all(
      needed.map((part) => {
        part.grid ??= readFile(part.file)
          .then((data) => readTotals(data, TOTALS_UNIT))
          .catch((error: unknown) => {
            part.grid = undefined; // Let the next shape try again.
            throw error;
          });
        return part.grid;
      }),
    );
  };
  return { version: manifest.version, gridsFor, loadTile: tileLoader(manifest.tiles, ZOOM, openTiles) };
}

export function openWorldAt(folder: URL): Promise<World> {
  const { readFile, openTiles } = webFiles(folder);
  return openWorld(readFile, openTiles);
}

/**
 * Count the people that the world grid has inside a ring. Works like countInside, except that
 * squares are never split between tiles. It gives no range: the grid's own error is far bigger
 * than the doubt about squares on the line.
 */
export async function countWorld(ring: Ring, world: World, maxTiles = Infinity): Promise<WorldCount> {
  const total = { population: 0, tilesLoaded: 0, tilesApproximated: 0 };
  for (const moved of ringPerWorld(ring)) {
    const tiles = (await world.gridsFor(moved)).map((grid) => classifyTiles(moved, grid));
    const cut = tiles.flatMap((t) => t.cut).sort(byPeople);
    const size = GRID_SIZE / 2 ** ZOOM;
    const detailed = cut.slice(0, maxTiles);
    const counts = await Promise.all(detailed.map((tile) => countTile(moved, tile, size, world.loadTile)));
    let population = 0;
    for (const { inside } of tiles) population += inside;
    for (const people of counts) population += people;
    // A line drawn just inside the US border can pass through hundreds of tiles without going
    // around anyone in the grid. If the busiest tiles show that, don't guess about the others.
    if (population > 0 || !detailed.length) {
      for (const { x, y, people } of cut.slice(maxTiles)) {
        population += people * Math.min(1, Math.abs(signedArea(ringInTile(moved, x, y, size))) / size ** 2);
      }
    }
    total.population += population;
    total.tilesLoaded += detailed.length;
    total.tilesApproximated += cut.length - detailed.length;
  }
  return total;
}

async function countTile(ring: Ring, { x, y }: CutTile, size: number, loadTile: LoadTile) {
  const data = await loadTile(x, y);
  if (!data) throw new Error(`World tile ${x}/${y} is missing`);
  const { people, corners } = readCells(data, x, y, ZOOM);
  // Squares can stick out of the tile, so keep the ring for a tile's width around it too.
  const lasso = clipToSquare(ring, (x - 1) * size, (y - 1) * size, 3 * size).map(
    (value, i) => value - (i % 2 ? y : x) * size,
  );
  const edges: number[] = [];
  for (let i = 0, j = lasso.length - 2; i < lasso.length; j = i, i += 2) {
    edges.push(lasso[j]!, lasso[j + 1]!, lasso[i]!, lasso[i + 1]!);
  }
  let population = 0;
  for (let i = 0; i < people.length; i++) {
    const square = corners.subarray(i * 8, i * 8 + 8);
    const left = Math.min(square[0]!, square[6]!);
    const right = Math.max(square[2]!, square[4]!);
    const [top, bottom] = [square[1]!, square[5]!];
    if (lineTouchesBox(edges, left, top, right, bottom)) {
      const share = Math.abs(sharedArea(lasso, square) / signedArea(square));
      if (share > 1e-9) population += people[i]! * Math.min(1, share); // Less is only rounding.
    } else if (contains(lasso, (left + right) / 2, (top + bottom) / 2)) {
      population += people[i]!;
    }
  }
  return population;
}
