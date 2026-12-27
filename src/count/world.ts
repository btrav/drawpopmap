import { clipToSquare, contains, sharedArea, signedArea, type Ring } from "./area";
import { readCells } from "./cells";
import { byPeople, GRID_SIZE, lineTouchesBox, ringInTile, ringPerWorld, ZOOM, type CutTile, type LoadTile } from "./count";
import type { Data } from "./data";

export interface WorldCount {
  population: number;
  tilesLoaded: number;
  tilesApproximated: number;
}

/**
 * Count the people that the world grid has inside a ring. Works like countInside, except that
 * squares are never split between tiles. It gives no range: the grid's own error is far bigger
 * than the doubt about squares on the line.
 */
export async function countWorld(ring: Ring, world: Pick<Data, "tilesFor" | "loadTile">, maxTiles = Infinity): Promise<WorldCount> {
  const total = { population: 0, tilesLoaded: 0, tilesApproximated: 0 };
  for (const moved of ringPerWorld(ring)) {
    const { inside, cut } = await world.tilesFor(moved);
    cut.sort(byPeople);
    const size = GRID_SIZE / 2 ** ZOOM;
    const detailed = cut.slice(0, maxTiles);
    const counts = await Promise.all(detailed.map((tile) => countTile(moved, tile, size, world.loadTile)));
    let population = inside;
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
