/** Read every world tile the way the browser does and check it. Run: npm run audit:world */
import { fork } from "node:child_process";
import { PMTiles, zxyToTileId } from "pmtiles";
import { signedArea } from "./area";
import { readCells } from "./cells";
import { localFiles } from "./local";
import { readTotals } from "./totals";

const WORKERS = 4;
const { readSmall, openTiles } = localFiles("world");
const manifest = JSON.parse(new TextDecoder().decode(await readSmall("manifest.json")));
const files: { firstId: number; lastId: number; tiles: PMTiles }[] = manifest.tiles.map(
  (t: { file: string; firstId: number; lastId: number }) => ({ ...t, tiles: new PMTiles(openTiles(t.file)) }),
);

/** Check one worker's share of the tiles. */
async function check(worker: number) {
  const found = { tiles: 0, wrong: 0, squares: 0, flat: 0, population: 0, listed: 0 };
  for (const { file, x: partX, y: partY } of manifest.totals) {
    const { zoom, keys, thousandths } = await readTotals(await readSmall(file), 10);
    const shift = 2 ** (zoom - manifest.totalsZoom);
    const end = Math.floor((keys.length * (worker + 1)) / WORKERS);
    for (let i = Math.floor((keys.length * worker) / WORKERS); i < end; i++) {
      const [x, y] = [keys[i]! % 2 ** zoom, Math.floor(keys[i]! / 2 ** zoom)];
      const id = zxyToTileId(zoom, x, y);
      const holder = files.find((f) => f.firstId <= id && id <= f.lastId)!;
      const { people, corners } = readCells((await holder.tiles.getZxy(zoom, x, y))!.data, x, y, zoom);
      let sum = 0;
      for (const [j, p] of people.entries()) {
        sum += p;
        // A square trimmed to nothing could never be counted when a line cuts its tile.
        if (Math.abs(signedArea(corners.subarray(j * 8, j * 8 + 8))) < 1) found.flat++;
      }
      // Each part of the world has its own tiles, so no tile can be listed twice.
      const misplaced = Math.floor(x / shift) !== partX || Math.floor(y / shift) !== partY;
      if (misplaced || Math.abs(sum - thousandths[i]! / 1000) > 0.01) found.wrong++;
      found.tiles++;
      found.squares += people.length;
      found.population += sum;
      found.listed += thousandths[i]! / 1000;
    }
  }
  return found;
}

type Found = Awaited<ReturnType<typeof check>>;

if (process.send) {
  process.send(await check(Number(process.argv[2])), () => process.exit());
} else {
  const parts = await Promise.all(
    Array.from({ length: WORKERS }, (_, worker) => {
      return new Promise<Found>((resolve, reject) => {
        const child = fork(process.argv[1]!, [String(worker)]);
        child.once("message", (found) => resolve(found as Found));
        child.once("exit", (code) => reject(new Error(`A worker stopped early (${code})`)));
      });
    }),
  );
  const sum = (key: keyof Found) => parts.reduce((total, part) => total + part[key], 0);
  let stored = 0;
  for (const { tiles } of files) stored += (await tiles.getHeader()).numAddressedTiles;
  console.log(
    `${sum("tiles")} tiles listed, ${stored} stored, ${sum("wrong")} wrong\n` +
      `${sum("squares")} squares, ${sum("flat")} with no area\n` +
      `population ${sum("population").toFixed(1)} in the tiles, ${sum("listed").toFixed(1)} in the totals`,
  );
  process.exitCode = sum("wrong") || sum("flat") || stored !== sum("tiles") ? 1 : 0;
}
