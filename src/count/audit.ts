/** Read every finished tile the way the browser does and check the people in it. Run: npm run audit 08 */
import { readFile } from "node:fs/promises";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { PMTiles } from "pmtiles";
import { openLocal } from "./local";

const [name = "08"] = process.argv.slice(2);
const { grid, loadTile, openTiles } = await openLocal(name);
const splitShares = new Map<number, number>();
let whole = 0;
let population = 0;
let listed = 0;
let wrongTiles = 0;
for (const [i, key] of grid.keys.entries()) {
  const [x, y] = [key % 2 ** grid.zoom, Math.floor(key / 2 ** grid.zoom)];
  const people = grid.thousandths[i]! / 1000;
  const layer = new VectorTile(new PbfReader(new Uint8Array((await loadTile(x, y))!))).layers["blocks"]!;
  let sum = 0;
  for (let j = 0; j < layer.length; j++) {
    const { id, properties } = layer.feature(j);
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
const manifest = JSON.parse(await readFile(`public/data/${name}/manifest.json`, "utf8"));
for (const { file } of manifest.tiles) {
  stored += (await new PMTiles(openTiles(file)).getHeader()).numAddressedTiles;
}
const incomplete = [...splitShares.values()].filter((s) => Math.abs(s - 1) > 1e-5).length;
console.log(
  `${grid.keys.length} tiles listed, ${stored} stored, ${wrongTiles} that differ from their total\n` +
    `${whole + splitShares.size} blocks, ${splitShares.size} of them split, ${incomplete} with a piece missing or repeated\n` +
    `population ${population.toFixed(2)} in the tiles, ${listed.toFixed(2)} in the totals`,
);
process.exitCode = wrongTiles || incomplete || stored !== grid.keys.length ? 1 : 0;
