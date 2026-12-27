/** Read every finished tile the way the browser does and check the people in it. Run: npm run audit 08 */
import { tileIdToZxy } from "pmtiles";
import { readBlocks } from "./blocks";
import { ZOOM } from "./count";
import { everyTile, openLocal } from "./local";

const [name = "08"] = process.argv.slice(2);
const grids = await (await openLocal(name)).everyGrid();
const totals = new Map(grids.flatMap(({ keys, thousandths }) => [...keys].map((key, i) => [key, thousandths[i]! / 1000] as const)));
let laterTotal = 0;
for (const { later = [] } of grids) for (const thousandths of later) laterTotal += thousandths / 1000;
let laterPopulation = 0;
const splitShares = new Map<number, number>();
let whole = 0;
let population = 0;
let listed = 0;
let stored = 0;
let wrongTiles = 0;
for await (const [id, data] of everyTile(name)) {
  const [, x, y] = tileIdToZxy(id);
  const people = totals.get(y * 2 ** ZOOM + x) ?? NaN;
  let sum = 0;
  for (const { population, later, share, id: block } of readBlocks(data)) {
    sum += population * share;
    laterPopulation += later * share;
    if (block === undefined) whole++;
    else splitShares.set(block, (splitShares.get(block) ?? 0) + share);
  }
  if (!(Math.abs(sum - people) <= 0.01)) wrongTiles++;
  population += sum;
  listed += people;
  stored++;
}
const incomplete = [...splitShares.values()].filter((s) => Math.abs(s - 1) > 1e-9).length;
console.log(
  `${totals.size} tiles listed, ${stored} stored, ${wrongTiles} that differ from their total\n` +
    `${whole + splitShares.size} blocks, ${splitShares.size} of them split, ${incomplete} with a piece missing or repeated\n` +
    `population ${population.toFixed(2)} in the tiles, ${listed.toFixed(2)} in the totals\n` +
    `July 2025: ${laterPopulation.toFixed(2)} in the tiles, ${laterTotal.toFixed(2)} in the totals`,
);
process.exitCode = Math.abs(laterPopulation - laterTotal) > 1 || wrongTiles || incomplete || stored !== totals.size ? 1 : 0;
