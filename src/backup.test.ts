import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import type { StyleSpecification } from "maplibre-gl";
import { expect, test } from "vitest";
import { backupStyle, keepLayers, type BackupFile } from "./backup";

const bytes = readFileSync("public/backup-map.bin");
const file = JSON.parse(gunzipSync(bytes).toString()) as BackupFile;

test("the backup map is a map style that needs nothing from anywhere else", () => {
  const style = backupStyle(file);
  expect(validateStyleMin(style)).toEqual([]);
  expect(JSON.stringify(style)).not.toContain("http");
  expect(bytes.length).toBeLessThan(400_000);
});

test("its corners and names are on Earth", () => {
  for (const line of [...file.land.flat(), ...file.lakes.flat(), ...file.borders, ...file.regionBorders]) {
    let [x, y] = [0, 0];
    for (let i = 0; i < line.length; i += 2) {
      x += line[i]!;
      y += line[i + 1]!;
      if (Math.abs(x * file.step) > 180.01 || Math.abs(y * file.step) > 90.01) throw new Error(`${x}, ${y}`);
    }
  }
  const names = [...file.countries, ...file.regions, ...file.cities];
  expect(names.filter(([name, lng, lat]) => !name || Math.abs(lng) > 180 || Math.abs(lat) > 90)).toEqual([]);
});

test("shapes stay when the map is changed, with dots under the names", () => {
  const layer = (id: string, source: string, type = "line") => ({ id, source, type });
  const style = (layers: object[], sources: string[]) =>
    ({ version: 8, layers, sources: Object.fromEntries(sources.map((id) => [id, { type: "geojson", data: "" }])) }) as unknown as StyleSpecification;
  const old = style([layer("road", "tiles"), layer("dots", "dots"), layer("town", "tiles", "symbol"), layer("shape-line", "shape")], ["tiles", "dots", "shape"]);
  const simple = style([layer("land", "land"), layer("label", "land", "symbol")], ["land"]);
  const kept = keepLayers(old, simple, ["shape", "dots"]);
  expect(kept.layers.map(({ id }) => id)).toEqual(["land", "dots", "label", "shape-line"]);
  expect(Object.keys(kept.sources)).toEqual(["land", "dots", "shape"]);
  expect(keepLayers(undefined, simple, ["shape"])).toBe(simple);
});
