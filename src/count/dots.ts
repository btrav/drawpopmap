import { contains, type Ring } from "./area";
import { readNumbers, unzip } from "./bytes";
import { boundsOf, GRID_SIZE, ringPerWorld, toOutline, type Grid } from "./count";
import type { Data } from "./data";

/** People at one place, in grid units. */
export interface Place {
  x: number;
  y: number;
  people: number;
}

export interface Dots {
  /** Each dot stands for the people in a tile of this zoom. */
  zoom: number;
  /** Whether the numbers come from the overview, which has them to within about 5%. */
  isRough: boolean;
  dots: { at: [lng: number, lat: number]; people: number }[];
}

/** Shapes smaller than this many zoom 12 tiles get no dots. There, the map shows the towns. */
const FEWEST = 6;
/** Most dots across a shape. */
const MOST = 30;
/** Leave out dots for less than this share of the people. In a crowded place they only add noise. */
const LEAST = 1e-4;
/** The overview has tiles of this zoom. */
const OVERVIEW_ZOOM = 9;

/** Read an overview file. See write_overview in pipeline/package.py. */
export async function readOverview(zipped: Uint8Array<ArrayBuffer>): Promise<Place[]> {
  const bytes = await unzip(zipped, "The overview");
  const n = bytes.length < 4 ? 0 : new DataView(bytes.buffer).getUint32(0, true);
  if (bytes.length !== 4 + 6 * n) throw new Error("The overview is damaged: its size doesn't match its contents");
  const across = 2 ** OVERVIEW_ZOOM;
  const size = GRID_SIZE / across;
  let key = 0;
  return Array.from(readNumbers(bytes, 4, n), (step, i) => {
    key += step;
    const middle = bytes[4 + 5 * n + i]!;
    return {
      x: ((key % across) + ((middle >> 4) + 0.5) / 16) * size,
      y: (Math.floor(key / across) + ((middle & 15) + 0.5) / 16) * size,
      people: 2 ** (bytes[4 + 4 * n + i]! / 8),
    };
  });
}

/** The middle of each tile, with its people. */
export function tilePlaces({ zoom, keys, thousandths }: Grid): Place[] {
  const across = 2 ** zoom;
  const size = GRID_SIZE / across;
  return Array.from(keys, (key, i) => ({
    x: ((key % across) + 0.5) * size,
    y: (Math.floor(key / across) + 0.5) * size,
    people: thousandths[i]! / 1000,
  }));
}

/** Where the people in a ring live, roughly, as at most about MOST dots across. */
export async function findDots(ring: Ring, sets: Pick<Data, "gridsNear" | "overview">[]): Promise<Dots> {
  const [left, top, right, bottom] = boundsOf(ring);
  const tiles = (Math.max(right - left, bottom - top) / GRID_SIZE) * 2 ** 12;
  const zoom = 12 - Math.max(0, Math.ceil(Math.log2(tiles / MOST)));
  const isRough = zoom <= OVERVIEW_ZOOM;
  if (tiles < FEWEST) return { zoom, isRough, dots: [] };
  const size = GRID_SIZE / 2 ** zoom;
  const cells = new Map<string, Place>();
  for (const moved of ringPerWorld(ring)) {
    const shift = ring[0]! - moved[0]!;
    const [west, north, east, south] = boundsOf(moved);
    for (const set of sets) {
      const places = isRough ? await set.overview() : (await set.gridsNear(moved)).flatMap(tilePlaces);
      for (const { x, y, people } of places) {
        if (x < west || x > east || y < north || y > south || !people || !contains(moved, x, y)) continue;
        const key = `${Math.floor((x + shift) / size)}/${Math.floor(y / size)}`;
        const cell = cells.get(key) ?? { x: 0, y: 0, people: 0 };
        cell.x += (x + shift) * people;
        cell.y += y * people;
        cell.people += people;
        cells.set(key, cell);
      }
    }
  }
  const total = [...cells.values()].reduce((sum, { people }) => sum + people, 0);
  const shown = [...cells.values()].filter(({ people }) => people >= total * LEAST);
  const dots = shown.map(({ x, y, people }) => ({ at: toOutline([x / people, y / people])[0]!, people }));
  return { zoom, isRough, dots };
}
