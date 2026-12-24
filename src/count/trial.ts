/** Compare the counter with the exact counts from pipeline/truth.py. Run: npm run trial 08 12 */
import { open, readFile } from "node:fs/promises";
import { PMTiles } from "pmtiles";
import { countInside, gridFromSums } from "./count";

const [state = "08", zoom = "12"] = process.argv.slice(2);
const base = `public/data/${state}_z${zoom}`;
const grid = gridFromSums(JSON.parse(await readFile(`${base}.sums.json`, "utf8")));
const file = await open(`${base}.pmtiles`);
let bytes = 0;
const tiles = new PMTiles({
  getKey: () => base,
  async getBytes(offset, length) {
    const buffer = new Uint8Array(length);
    const { bytesRead } = await file.read(buffer, 0, length, offset);
    bytes += bytesRead;
    return { data: buffer.buffer.slice(0, bytesRead) };
  },
});
const load = async (x: number, y: number) => (await tiles.getZxy(grid.zoom, x, y))?.data;
const truth: { km: number; ring: number[]; population: number; whole: number; touched: number }[] =
  JSON.parse(await readFile(`data/out/${state}_truth.json`, "utf8"));
const pct = (v: number[], q: number) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(q * v.length))]!;

for (const maxTiles of [Infinity, 100, 50]) {
  const rows = [];
  for (const t of truth) {
    bytes = 0;
    const start = performance.now();
    const c = await countInside(t.ring, grid, load, maxTiles);
    rows.push({ ...t, c, ms: performance.now() - start, kb: bytes / 1000 });
  }
  console.log(`\nz${zoom}, at most ${maxTiles} tiles`);
  for (const [from, to] of [[0, 2], [2, 20], [20, 100], [100, 999]] as const) {
    const g = rows.filter((r) => r.km >= from && r.km < to);
    const busy = g.filter((r) => r.population >= 100);
    const error = busy.map((r) => Math.abs(r.c.population - r.population) / r.population * 100);
    const people = g.map((r) => Math.abs(r.c.population - r.population));
    const width = busy.map((r) => (r.c.high - r.c.low) / r.population * 100);
    console.log(
      `${from}-${to} km: n=${g.length} (${busy.length} with 100+ people)`,
      `| error % median ${pct(error, 0.5)?.toFixed(4)} max ${Math.max(...error).toFixed(3)}`,
      `| max error ${Math.max(...people).toFixed(1)} people`,
      `| over 0.1%: ${error.filter((e) => e > 0.1).length}`,
      `| truth outside range ${g.filter((r) => r.population < r.c.low - 0.5 || r.population > r.c.high + 0.5).length}`,
      `| range narrower than truth ${g.filter((r) => r.c.low > r.whole + 0.5 || r.c.high < r.touched - 0.5).length}`,
      `| range width % median ${pct(width, 0.5)?.toFixed(1)}`,
      `| tiles median ${pct(g.map((r) => r.c.tilesLoaded), 0.5)} max ${Math.max(...g.map((r) => r.c.tilesLoaded))}`,
      `| kB median ${pct(g.map((r) => r.kb), 0.5).toFixed(0)} max ${Math.max(...g.map((r) => r.kb)).toFixed(0)}`,
      `| ms median ${pct(g.map((r) => r.ms), 0.5).toFixed(0)} max ${Math.max(...g.map((r) => r.ms)).toFixed(0)}`,
    );
  }
}
