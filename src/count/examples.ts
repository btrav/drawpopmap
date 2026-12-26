/** Count the first screen's examples and save the numbers. Run: npm run examples */
import { writeFileSync } from "node:fs";
import { circleOutline } from "../circle";
import { MAX_TILES } from "../config";
import { EXAMPLES } from "../examples";
import { readLink, type Shape } from "../link";
import type { Counts } from "../result";
import { countAnywhere, toGrid } from "./count";
import { localFiles, openLocal } from "./local";
import { countWorld, openWorld } from "./world";

const usData = await openLocal("us");
const files = localFiles("world");
const worldData = await openWorld(files.readSmall, files.openTiles);

async function count(shape: Shape): Promise<Counts> {
  const outline = "circle" in shape ? circleOutline(shape.circle)! : [];
  const ring = "ring" in shape ? shape.ring : outline.flatMap(([lng, lat]) => toGrid(lng, lat));
  const us = await countAnywhere(ring, usData.grid, usData.loadTile, MAX_TILES);
  const { population: world } = await countWorld(ring, worldData, MAX_TILES);
  // Name the same data versions as the site does, or a shared link would say that the data changed.
  return { us, world, versions: [us.population ? usData.version : null, world ? worldData.version : null] };
}

const counted: Record<string, Counts[]> = {};
for (const { label, link } of EXAMPLES) {
  counted[link] = await Promise.all(readLink(link)!.shapes.map(count));
  console.log(label, counted[link].map(({ us, world }) => Math.round(us.population + (world ?? 0)).toLocaleString("en-US")));
}
writeFileSync("src/examples.json", `${JSON.stringify(counted, null, 2)}\n`);
process.exit(0); // The data files are still open.
