import { expect, test } from "vitest";
import { contains } from "./area";
import { classifyTiles, countAnywhere, countInside, GRID_SIZE, peopledTiles, type Grid } from "./count";

const ZOOM = 5;
const ACROSS = 2 ** ZOOM;
const SIZE = GRID_SIZE / ACROSS;

function toGridData(tiles: [x: number, y: number, people: number][]): Grid {
  const rows = tiles
    .map(([x, y, people]) => [y * ACROSS + x, Math.round(people * 1000)] as const)
    .sort((a, b) => a[0] - b[0]);
  return {
    zoom: ZOOM,
    keys: Uint32Array.from(rows, ([key]) => key),
    thousandths: Uint32Array.from(rows, ([, thousandths]) => thousandths),
  };
}

/** Random numbers that are the same on every run. */
function randomizer(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/** The slow, obvious check: does any edge pass through the tile? */
function lineEnters(ring: number[], x: number, y: number): boolean {
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    // Cut the edge down to the part inside the tile. Anything left means it enters.
    let from = 0;
    let to = 1;
    for (const [a, b, low] of [
      [ring[j]!, ring[i]!, x * SIZE],
      [ring[j + 1]!, ring[i + 1]!, y * SIZE],
    ] as const) {
      const atLow = (low - a) / (b - a);
      const atHigh = (low + SIZE - a) / (b - a);
      from = Math.max(from, Math.min(atLow, atHigh));
      to = Math.min(to, Math.max(atLow, atHigh));
    }
    if (from < to) return true;
  }
  return false;
}

test("tiles are sorted into inside, cut and outside, the same as checking each one slowly", () => {
  const random = randomizer(7);
  for (let shape = 0; shape < 200; shape++) {
    // Leave some tiles out, as places without people are in the real data.
    const tiles: [number, number, number][] = [];
    for (let x = 0; x < ACROSS; x++) {
      for (let y = 0; y < ACROSS; y++) {
        if (random() < 0.7) tiles.push([x, y, Math.round(random() * 1e6) / 1000]);
      }
    }
    // A spiky star around a random point. Some reach past the edge of the world.
    const corners = 3 + Math.floor(random() * 40);
    const reach = random() * 0.5 * GRID_SIZE;
    const [cx, cy] = [random() * GRID_SIZE, random() * GRID_SIZE];
    const ring = Array.from({ length: corners }, (_, i) => {
      const angle = (i / corners) * 2 * Math.PI;
      const radius = reach * (0.2 + random());
      return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
    }).flat();

    const cut = tiles.filter(([x, y]) => lineEnters(ring, x, y));
    const inside = tiles.filter(
      (tile) => !cut.includes(tile) && contains(ring, (tile[0] + 0.5) * SIZE, (tile[1] + 0.5) * SIZE),
    );
    const found = classifyTiles(ring, toGridData(tiles));
    const names = (list: { x: number; y: number }[]) => list.map(({ x, y }) => `${x}/${y}`).sort();
    expect(names(found.cut)).toEqual(names(cut.map(([x, y]) => ({ x, y }))));
    expect(found.inside).toBeCloseTo(inside.reduce((sum, tile) => sum + tile[2], 0), 6);
  }
});

test("tiles past the limit are counted by area", async () => {
  // The shape goes around 100 people, and covers half of a tile with 50.
  const size = GRID_SIZE / 2 ** 12;
  const ring = [2.5, 2.5, 4.5, 2.5, 4.5, 4.5, 2.5, 4.5].map((v) => v * size);
  const tiles = { inside: 100, laterInside: 110, cut: [{ x: 4, y: 3, people: 50, later: 40, edges: [] }] };
  const count = await countInside(ring, tiles, () => Promise.reject(new Error("not needed")), 0);
  expect(count).toEqual({ population: 125, low: 100, high: 150, later: 130, tilesLoaded: 0, tilesApproximated: 1 });
});

test("a line finds the tiles with people that it passes through", () => {
  const grid = toGridData([[3, 3, 100], [5, 3, 50], [5, 4, 20]]);
  const line = [3.5, 3.5, 5.5, 3.6].map((v) => v * SIZE); // Tile 4/3 is empty.
  expect(peopledTiles(line, grid)).toEqual([[3, 3], [5, 3]]);
});

test("a ring across the edge of the world counts both sides, in any copy of the world", async () => {
  const grid = toGridData([[0, 9, 7], [ACROSS - 1, 9, 50], [5, 9, 900]]);
  const never = () => Promise.reject(new Error("No tile is cut"));
  const [left, top, right, bottom] = [-1.5, 8.5, 1.5, 10.5].map((v) => v * SIZE) as [number, number, number, number];
  for (const world of [-2, 0, 1, 3]) {
    const move = world * GRID_SIZE;
    const ring = [left + move, top, right + move, top, right + move, bottom, left + move, bottom];
    expect((await countAnywhere(ring, { tilesFor: async (part) => classifyTiles(part, grid), loadTile: never })).population).toBe(57);
  }
});
