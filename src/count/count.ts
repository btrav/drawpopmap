import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { clipToSquare, contains, sharedArea, signedArea, type Ring } from "./area";

/** Data is stored on a grid this many units wide around the whole world (Web Mercator). */
export const GRID_SIZE = 2 ** 24;

export interface Grid {
  zoom: number;
  /** People in each tile that has any, as [x, y, population]. */
  tiles: [number, number, number][];
}

export interface Count {
  population: number;
  /** Lowest and highest possible totals, given that we don't know where in a cut block people live. */
  low: number;
  high: number;
  tilesLoaded: number;
  tilesApproximated: number;
}

export type LoadTile = (x: number, y: number) => Promise<ArrayBuffer | Uint8Array | undefined>;

export function toGrid(lng: number, lat: number): [number, number] {
  const y = (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;
  return [((lng + 180) / 360) * GRID_SIZE, y * GRID_SIZE];
}

/** Tiles that the ring's line passes through, keyed "x/y", with the edges in each. */
function tilesOnLine(ring: Ring, size: number): Map<string, number[]> {
  const found = new Map<string, number[]>();
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const ax = ring[j]!;
    const ay = ring[j + 1]!;
    const bx = ring[i]!;
    const by = ring[i + 1]!;
    for (let tx = Math.floor(Math.min(ax, bx) / size); tx <= Math.floor(Math.max(ax, bx) / size); tx++) {
      // The part of the edge within this column of tiles.
      const t0 = ax === bx ? 0 : Math.min(1, Math.max(0, (tx * size - ax) / (bx - ax)));
      const t1 = ax === bx ? 1 : Math.min(1, Math.max(0, ((tx + 1) * size - ax) / (bx - ax)));
      const y0 = ay + t0 * (by - ay);
      const y1 = ay + t1 * (by - ay);
      for (let ty = Math.floor(Math.min(y0, y1) / size); ty <= Math.floor(Math.max(y0, y1) / size); ty++) {
        const key = `${tx}/${ty}`;
        const edges = found.get(key);
        if (edges) edges.push(ax, ay, bx, by);
        else found.set(key, [ax, ay, bx, by]);
      }
    }
  }
  return found;
}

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
  grid: Grid,
  loadTile: LoadTile,
  maxTiles = Infinity,
): Promise<Count> {
  const size = GRID_SIZE / 2 ** grid.zoom;
  const onLine = tilesOnLine(ring, size);
  const direction = Math.sign(signedArea(ring));
  let population = 0;
  let below = 0;
  let above = 0;
  const cutTiles: [number, number, number][] = [];
  for (const tile of grid.tiles) {
    const [x, y, people] = tile;
    if (onLine.has(`${x}/${y}`)) cutTiles.push(tile);
    else if (contains(ring, (x + 0.5) * size, (y + 0.5) * size)) population += people;
  }
  cutTiles.sort((a, b) => b[2] - a[2]);

  const splitBlocks = new Map<number, SplitBlock>();
  const local = (x: number, y: number) => {
    const clipped = clipToSquare(ring, x * size, y * size, size);
    for (let i = 0; i < clipped.length; i += 2) {
      clipped[i]! -= x * size;
      clipped[i + 1]! -= y * size;
    }
    return clipped;
  };

  for (const [x, y, people] of cutTiles.slice(maxTiles)) {
    const inside = people * Math.min(1, Math.abs(signedArea(local(x, y))) / size ** 2);
    population += inside;
    below += inside;
    above += people - inside;
  }

  const detailed = cutTiles.slice(0, maxTiles);
  await Promise.all(
    detailed.map(async ([x, y]) => {
      const data = await loadTile(x, y);
      if (!data) throw new Error(`Tile ${x}/${y} is missing`);
      const layer = new VectorTile(new PbfReader(new Uint8Array(data))).layers["blocks"]!;
      const lasso = local(x, y);
      const edges = onLine.get(`${x}/${y}`)!;
      for (let i = 0; i < layer.length; i++) {
        const block = layer.feature(i);
        const share = block.properties["s"] as number | undefined;
        const total = block.properties["p"] as number;
        const people = total * (share ?? 1);
        const [left, top, right, bottom] = block.bbox!();
        const near = lineTouchesBox(edges, left! + x * size, top! + y * size, right! + x * size, bottom! + y * size);
        const rings = near ? block.loadGeometry().map((r) => r.slice(0, -1).flatMap((p) => [p.x, p.y])) : [];
        let part = 0;
        if (near) {
          let whole = 0;
          let shared = 0;
          for (const r of rings) {
            whole += signedArea(r);
            shared += sharedArea(lasso, r);
          }
          part = Math.min(1, Math.max(0, (direction * shared) / whole));
        } else if (contains(ring, (left! + right!) / 2 + x * size, (top! + bottom!) / 2 + y * size)) {
          part = 1;
        }
        const inside = people * part;
        const cut = part > 1e-9 && part < 1 - 1e-9;
        population += inside;
        if (share === undefined) {
          if (cut) {
            below += inside;
            above += people - inside;
          }
        } else {
          const id = block.id!;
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
    tilesLoaded: detailed.length,
    tilesApproximated: cutTiles.length - detailed.length,
  };
}

function lineTouchesBox(edges: number[], left: number, top: number, right: number, bottom: number) {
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
