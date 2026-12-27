import { clipToSquare, contains, sharedArea, signedArea, type Ring } from "./area";
import { readBlocks } from "./blocks";

/** Data is stored on a grid this many units wide around the whole world (Web Mercator). */
export const GRID_SIZE = 2 ** 24;
/** The zoom of the tiles that hold the details. */
export const ZOOM = 12;

/** The tiles that have people, in order of `keys`. */
export interface Grid {
  zoom: number;
  /** Where each tile is, as y * 2^zoom + x. Sorted, so tiles come row by row, west to east. */
  keys: Uint32Array;
  /** Thousandths of people in each tile. Whole numbers, so adding them up never rounds. */
  thousandths: Uint32Array | Float64Array;
  /** The same for July 2025, if there is an estimate. */
  later?: Uint32Array | Float64Array | undefined;
}

export interface CutTile {
  x: number;
  y: number;
  people: number;
  /** People in July 2025, or 0 if there is no estimate. This goes for all the counts below. */
  later: number;
  /** The parts of the ring that may pass through the tile, as [ax, ay, bx, by, ...]. */
  edges: number[];
}

/** How a ring meets the tiles: the people in tiles fully inside, and the tiles on its line. */
export interface Tiles {
  inside: number;
  laterInside: number;
  cut: CutTile[];
}

export interface Count {
  population: number;
  /** Lowest and highest possible totals, given that we don't know where in a cut block people live. */
  low: number;
  high: number;
  /** The population in July 2025. */
  later: number;
  tilesLoaded: number;
  tilesApproximated: number;
}

export type LoadTile = (x: number, y: number) => Promise<ArrayBuffer | Uint8Array | undefined>;

export function toGrid(lng: number, lat: number): [number, number] {
  const y = (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
  return [((lng + 180) / 360) * GRID_SIZE, y * GRID_SIZE];
}

/** Grid units back to longitude and latitude. */
function toLngLat(x: number, y: number): [lng: number, lat: number] {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / GRID_SIZE)));
  return [(x / GRID_SIZE) * 360 - 180, (lat * 180) / Math.PI];
}

/** A ring as a list of points. */
export const toOutline = (ring: Ring) =>
  Array.from({ length: ring.length / 2 }, (_, i) => toLngLat(ring[i * 2]!, ring[i * 2 + 1]!));

/** Tiles that the ring's line passes through, by key, with the edges in each. */
function tilesOnLine(ring: Ring, zoom: number): Map<number, number[]> {
  const across = 2 ** zoom;
  const size = GRID_SIZE / across;
  const found = new Map<number, number[]>();
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const ax = ring[j]!;
    const ay = ring[j + 1]!;
    const bx = ring[i]!;
    const by = ring[i + 1]!;
    // Columns past the edge of the world would share keys with real tiles in the next row.
    const first = Math.max(0, Math.floor(Math.min(ax, bx) / size));
    const last = Math.min(across - 1, Math.floor(Math.max(ax, bx) / size));
    for (let tx = first; tx <= last; tx++) {
      // The part of the edge within this column of tiles.
      const t0 = ax === bx ? 0 : Math.min(1, Math.max(0, (tx * size - ax) / (bx - ax)));
      const t1 = ax === bx ? 1 : Math.min(1, Math.max(0, ((tx + 1) * size - ax) / (bx - ax)));
      const y0 = ay + t0 * (by - ay);
      const y1 = ay + t1 * (by - ay);
      for (let ty = Math.floor(Math.min(y0, y1) / size); ty <= Math.floor(Math.max(y0, y1) / size); ty++) {
        const key = ty * across + tx;
        const edges = found.get(key);
        if (edges) edges.push(ax, ay, bx, by);
        else found.set(key, [ax, ay, bx, by]);
      }
    }
  }
  return found;
}

/** Position of the first key that is not below `key`. */
function findKey(keys: Uint32Array, key: number): number {
  let low = 0;
  let high = keys.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (keys[middle]! < key) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Where the ring crosses a horizontal line, from west to east. */
function crossingsAt(ring: Ring, y: number): number[] {
  const found: number[] = [];
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const yi = ring[i + 1]!;
    const yj = ring[j + 1]!;
    if (yi > y !== yj > y) found.push(((ring[j]! - ring[i]!) * (y - yi)) / (yj - yi) + ring[i]!);
  }
  return found.sort((a, b) => a - b);
}

/**
 * Add up the tiles fully inside the ring, and list the ones its line passes through.
 *
 * Testing every tile against every edge is slow with a whole country of tiles. Instead, find
 * where the ring crosses the middle of each row once, then walk along the row: a tile is
 * inside when an odd number of crossings are still ahead of it.
 */
export function classifyTiles(ring: Ring, grid: Grid): Tiles {
  const across = 2 ** grid.zoom;
  const size = GRID_SIZE / across;
  const onLine = tilesOnLine(ring, grid.zoom);
  let top = Infinity;
  let bottom = -Infinity;
  for (let i = 1; i < ring.length; i += 2) {
    top = Math.min(top, ring[i]!);
    bottom = Math.max(bottom, ring[i]!);
  }
  const start = findKey(grid.keys, Math.floor(top / size) * across);
  const end = findKey(grid.keys, (Math.floor(bottom / size) + 1) * across);
  const cut: CutTile[] = [];
  let thousandths = 0;
  let later = 0;
  let row = -1;
  let crossings: number[] = [];
  let passed = 0;
  for (let i = start; i < end; i++) {
    const key = grid.keys[i]!;
    const x = key % across;
    const y = (key - x) / across;
    if (y !== row) {
      row = y;
      crossings = crossingsAt(ring, (y + 0.5) * size);
      passed = 0;
    }
    const edges = onLine.get(key);
    if (edges) {
      cut.push({ x, y, people: grid.thousandths[i]! / 1000, later: (grid.later?.[i] ?? 0) / 1000, edges });
      continue;
    }
    while (passed < crossings.length && crossings[passed]! <= (x + 0.5) * size) passed++;
    if ((crossings.length - passed) % 2) {
      thousandths += grid.thousandths[i]!;
      later += grid.later?.[i] ?? 0;
    }
  }
  return { inside: thousandths / 1000, laterInside: later / 1000, cut };
}

/** Tiles with people that a line passes through, as [x, y]. */
export function peopledTiles(line: Ring, grid: Grid): [x: number, y: number][] {
  const across = 2 ** grid.zoom;
  return [...tilesOnLine(line, grid.zoom).keys()]
    .filter((key) => grid.keys[findKey(grid.keys, key)] === key)
    .map((key) => [key % across, Math.floor(key / across)]);
}

/** The part of a ring inside a tile, and `margin` around it, measured from the tile's top left. */
export function ringInTile(ring: Ring, x: number, y: number, size: number, margin = 0): number[] {
  return clipToSquare(ring, x * size - margin, y * size - margin, size + 2 * margin).map(
    (value, i) => value - (i % 2 ? y : x) * size,
  );
}

/** The edges of a ring as [ax, ay, bx, by, ...]. */
export function edgesOf(ring: Ring): number[] {
  const edges: number[] = [];
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    edges.push(ring[j]!, ring[j + 1]!, ring[i]!, ring[i + 1]!);
  }
  return edges;
}

/** Busiest first. Ties go by position, so the same shape always loads the same tiles. */
export const byPeople = (a: CutTile, b: CutTile) => b.people - a.people || a.x - b.x || a.y - b.y;

interface SplitBlock {
  population: number;
  known: number;
  inside: number;
  cut: boolean;
}

/**
 * Count the people inside a ring drawn in grid units. The ring must not cross itself.
 *
 * Tiles fully inside use their stored totals. Tiles on the line load their blocks, busiest
 * first; past `maxTiles`, the rest are counted by area and widen the range instead.
 */
export async function countInside(
  ring: Ring,
  tiles: Tiles,
  loadTile: LoadTile,
  maxTiles = Infinity,
): Promise<Count> {
  const size = GRID_SIZE / 2 ** ZOOM;
  const cutTiles = tiles.cut.sort(byPeople);
  let population = tiles.inside;
  let laterPopulation = tiles.laterInside;
  let below = 0;
  let above = 0;

  const splitBlocks = new Map<number, SplitBlock>();

  for (const { x, y, people, later } of cutTiles.slice(maxTiles)) {
    const share = Math.min(1, Math.abs(signedArea(ringInTile(ring, x, y, size))) / size ** 2);
    const inside = people * share;
    population += inside;
    laterPopulation += later * share;
    below += inside;
    above += people - inside;
  }

  const detailed = cutTiles.slice(0, maxTiles);
  await Promise.all(
    detailed.map(async ({ x, y }) => {
      const data = await loadTile(x, y);
      if (!data) throw new Error(`Tile ${x}/${y} is missing`);
      // Simplified blocks can stick out of the tile, so keep the ring for a tile's width around it.
      const lasso = ringInTile(ring, x, y, size, size);
      const edges = edgesOf(lasso);
      for (const { population: total, later, share, id, rings, area, left, top, right, bottom } of readBlocks(data)) {
        const people = total * share;
        let part = 0;
        if (lineTouchesBox(edges, left, top, right, bottom)) {
          let shared = 0;
          for (const r of rings) shared += sharedArea(lasso, r);
          part = Math.min(1, Math.abs(shared / area));
        } else if (contains(lasso, (left + right) / 2, (top + bottom) / 2)) {
          part = 1;
        }
        const inside = people * part;
        const cut = part > 1e-9 && part < 1 - 1e-9;
        population += inside;
        laterPopulation += later * share * part;
        if (id === undefined) {
          if (cut) {
            below += inside;
            above += people - inside;
          }
        } else {
          const b = splitBlocks.get(id) ?? { population: total, known: 0, inside: 0, cut: false };
          b.known += people;
          b.inside += inside;
          b.cut ||= cut;
          splitBlocks.set(id, b);
        }
      }
    }),
  );
  for (const b of splitBlocks.values()) {
    if (!b.cut && (b.inside < 1e-9 || b.inside > b.known - 1e-9)) continue;
    const elsewhere = Math.max(0, b.population - b.known);
    below += b.inside + elsewhere;
    above += b.known - b.inside + elsewhere;
  }
  return {
    population,
    low: Math.max(0, population - below),
    high: population + above,
    later: laterPopulation,
    tilesLoaded: detailed.length,
    tilesApproximated: cutTiles.length - detailed.length,
  };
}

/** Whether any of the edges, listed as [ax, ay, bx, by, ...], may touch a box. */
export function lineTouchesBox(edges: number[], left: number, top: number, right: number, bottom: number) {
  for (let i = 0; i < edges.length; i += 4) {
    const ax = edges[i]!;
    const ay = edges[i + 1]!;
    const bx = edges[i + 2]!;
    const by = edges[i + 3]!;
    if (Math.max(ax, bx) < left || Math.min(ax, bx) > right) continue;
    if (Math.max(ay, by) < top || Math.min(ay, by) > bottom) continue;
    const side = (x: number, y: number) => Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
    const s = side(left, top);
    if (s !== 0 && s === side(right, top) && s === side(right, bottom) && s === side(left, bottom)) continue;
    return true;
  }
  return false;
}

/** The box around a ring. */
export function boundsOf(ring: Ring): [left: number, top: number, right: number, bottom: number] {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < ring.length; i += 2) {
    left = Math.min(left, ring[i]!);
    right = Math.max(right, ring[i]!);
    top = Math.min(top, ring[i + 1]!);
    bottom = Math.max(bottom, ring[i + 1]!);
  }
  return [left, top, right, bottom];
}

/** Whether a ring goes round the whole world, so that some places would count twice. */
export function isWiderThanWorld(ring: Ring): boolean {
  let west = Infinity;
  let east = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    west = Math.min(west, ring[i]!);
    east = Math.max(east, ring[i]!);
  }
  return east - west > GRID_SIZE;
}

/**
 * A ring may run past the edge of the world, as one across the 180 degree line in Alaska does.
 * Returns a copy for each world it touches, moved to fit.
 */
export function ringPerWorld(ring: Ring): number[][] {
  let west = Infinity;
  let east = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    west = Math.min(west, ring[i]!);
    east = Math.max(east, ring[i]!);
  }
  const copies: number[][] = [];
  for (let start = Math.floor(west / GRID_SIZE) * GRID_SIZE; start < east; start += GRID_SIZE) {
    copies.push(Array.from(ring, (value, i) => (i % 2 ? value : value - start)));
  }
  return copies;
}

/** Count a ring that may run past the edge of the world. */
export async function countAnywhere(
  ring: Ring,
  data: { tilesFor: (ring: Ring) => Promise<Tiles>; loadTile: LoadTile },
  maxTiles = Infinity,
): Promise<Count> {
  const total = { population: 0, low: 0, high: 0, later: 0, tilesLoaded: 0, tilesApproximated: 0 };
  for (const moved of ringPerWorld(ring)) {
    const part = await countInside(moved, await data.tilesFor(moved), data.loadTile, maxTiles);
    for (const key of Object.keys(total) as (keyof Count)[]) total[key] += part[key];
  }
  return total;
}
