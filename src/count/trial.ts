/** Compare the counter with the exact counts from pipeline/truth.py. Run: npm run trial 08 */
import { readFile } from "node:fs/promises";
import { countInside } from "./count";
import { openLocal } from "./local";

const [name = "08"] = process.argv.slice(2);
const { grid, loadTile, read } = await openLocal(name);

interface Truth {
  place: string;
  km: number;
  ring: number[];
  population: number;
  whole: number;
  touched: number;
  states: number;
}
const truth: Truth[] = JSON.parse(await readFile(`data/out/${name}_truth.json`, "utf8"));
const pct = (v: number[], q: number) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(q * v.length))]!;

for (const maxTiles of [Infinity, 100, 50]) {
  const rows = [];
  for (const t of truth) {
    read.bytes = 0;
    const start = performance.now();
    const c = await countInside(t.ring, grid, loadTile, maxTiles);
    const ms = performance.now() - start;
    const people = Math.abs(c.population - t.population);
    rows.push({ ...t, c, ms, kb: read.bytes / 1000, people, error: (people / t.population) * 100 });
  }
  type Row = (typeof rows)[number];
  console.log(`\nAt most ${maxTiles} tiles`);
  const report = (label: string, g: Row[]) => {
    const busy = g.filter((r) => r.population >= 100);
    const error = busy.map((r) => r.error);
    const width = busy.map((r) => (r.c.high - r.c.low) / r.population * 100);
    const over = busy.filter((r) => r.error > 0.1);
    console.log(
      `${label}: n=${g.length} (${busy.length} with 100+ people)`,
      `| error % median ${pct(error, 0.5)?.toFixed(4)} max ${Math.max(...error).toFixed(3)}`,
      `| max error ${Math.max(...g.map((r) => r.people)).toFixed(1)} people`,
      `| over 0.1%: ${over.length}, ${over.filter((r) => r.people <= 3).length} of them within 3 people`,
      `| truth outside range ${g.filter((r) => r.population < r.c.low - 0.5 || r.population > r.c.high + 0.5).length}`,
      `| range narrower than truth ${g.filter((r) => r.c.low > r.whole + 0.5 || r.c.high < r.touched - 0.5).length}`,
      `| range width % median ${pct(width, 0.5)?.toFixed(1)}`,
      `| tiles median ${pct(g.map((r) => r.c.tilesLoaded), 0.5)} max ${Math.max(...g.map((r) => r.c.tilesLoaded))}`,
      `| kB median ${pct(g.map((r) => r.kb), 0.5).toFixed(0)} max ${Math.max(...g.map((r) => r.kb)).toFixed(0)}`,
      `| ms median ${pct(g.map((r) => r.ms), 0.5).toFixed(0)} max ${Math.max(...g.map((r) => r.ms)).toFixed(0)}`,
    );
  };
  report("everything", rows);
  const random = rows.filter((r) => !r.place);
  for (const [from, to] of [[0, 2], [2, 20], [20, 100], [100, 999]] as const) {
    const g = random.filter((r) => r.km >= from && r.km < to);
    if (g.length) report(`random ${from}-${to} km`, g);
  }
  const several = rows.filter((r) => r.states > 1);
  if (several.length) report("several states", several);
  for (const place of new Set(rows.map((r) => r.place).filter(Boolean))) {
    report(place, rows.filter((r) => r.place === place));
  }
  for (const r of rows.filter((r) => r.error > 0.1 && r.people > 0.5)) {
    console.log(
      `  over 0.1%: ${r.place || "random"} ${r.km} km, truth ${r.population.toFixed(1)},`,
      `counted ${r.c.population.toFixed(1)}, off by ${r.people.toFixed(1)} people (${r.error.toFixed(3)}%),`,
      `${r.c.tilesApproximated} tiles by area`,
    );
  }
}
