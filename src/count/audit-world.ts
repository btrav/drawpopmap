/** Read every world tile the way the browser does and check it. Run: npm run audit:world */
import { fork } from "node:child_process";
import { tileIdToZxy } from "pmtiles";
import { signedArea } from "./area";
import { readCells } from "./cells";
import { everyTile, localFiles } from "./local";
import { readTotals } from "./totals";

const WORKERS = 4;
const { readFile } = localFiles("world");
const manifest = JSON.parse(new TextDecoder().decode(await readFile("manifest.json")));

/** The people that the totals list for each tile. */
async function readListed() {
  const listed = new Map<number, number>();
  let repeated = 0;
  for (const { file, x: partX, y: partY } of manifest.totals) {
    const { zoom, keys, thousandths } = await readTotals(await readFile(file), 10);
    const shift = 2 ** (zoom - manifest.totalsZoom);
    for (const [i, key] of keys.entries()) {
      const misplaced = Math.floor((key % 2 ** zoom) / shift) !== partX || Math.floor(key / 2 ** zoom / shift) !== partY;
      if (misplaced || listed.has(key)) repeated++;
      listed.set(key, thousandths[i]! / 1000);
    }
  }
  return { listed, repeated };
}

/** Check one worker's share of the tile files. */
async function check(worker: number) {
  const { listed } = await readListed();
  const found = { tiles: 0, wrong: 0, squares: 0, flat: 0, population: 0 };
  for await (const [id, data] of everyTile("world", worker, WORKERS)) {
    const [zoom, x, y] = tileIdToZxy(id);
    const { people, corners } = readCells(data, x, y, zoom);
    let sum = 0;
    for (const [j, p] of people.entries()) {
      sum += p;
      // A square with no area could never be counted when a line cuts its tile.
      if (Math.abs(signedArea(corners.subarray(j * 8, j * 8 + 8))) < 1) found.flat++;
    }
    if (!(Math.abs(sum - (listed.get(y * 2 ** zoom + x) ?? NaN)) <= 0.01)) found.wrong++;
    found.tiles++;
    found.squares += people.length;
    found.population += sum;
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
  const { listed, repeated } = await readListed();
  const total = [...listed.values()].reduce((a, b) => a + b, 0);
  console.log(
    `${listed.size} tiles listed, ${repeated} misplaced, ${sum("tiles")} stored, ${sum("wrong")} wrong\n` +
      `${sum("squares")} squares, ${sum("flat")} with no area\n` +
      `population ${sum("population").toFixed(1)} in the tiles, ${total.toFixed(1)} in the totals`,
  );
  process.exitCode = repeated || sum("wrong") || sum("flat") || sum("tiles") !== listed.size ? 1 : 0;
}
