/** Read every finished tile the way the browser does and check the people in it. Run: npm run audit 08 */
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { openLocal } from "./local";

const [name = "08"] = process.argv.slice(2);
const { grid, files, load } = await openLocal(name);
const splitShares = new Map<number, number>();
let whole = 0;
let population = 0;
let listed = 0;
let wrongTiles = 0;
for (const [x, y, people] of grid.tiles) {
  const layer = new VectorTile(new PbfReader(new Uint8Array((await load(x, y))!))).layers["blocks"]!;
  let sum = 0;
  for (let i = 0; i < layer.length; i++) {
    const { id, properties } = layer.feature(i);
    const share = properties["s"] as number | undefined;
    sum += (properties["p"] as number) * (share ?? 1);
    if (share === undefined) whole++;
    else splitShares.set(id!, (splitShares.get(id!) ?? 0) + share);
  }
  if (Math.abs(sum - people) > 0.01) wrongTiles++;
  population += sum;
  listed += people;
}
let stored = 0;
for (const { tiles } of files) stored += (await tiles.getHeader()).numAddressedTiles;
const incomplete = [...splitShares.values()].filter((s) => Math.abs(s - 1) > 1e-5).length;
console.log(
  `${grid.tiles.length} tiles listed, ${stored} stored, ${wrongTiles} that differ from their total\n` +
    `${whole + splitShares.size} blocks, ${splitShares.size} of them split, ${incomplete} with a piece missing or repeated\n` +
    `population ${population.toFixed(2)} in the tiles, ${listed.toFixed(2)} in the totals`,
);
process.exitCode = wrongTiles || incomplete || stored !== grid.tiles.length ? 1 : 0;
