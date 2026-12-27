import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { makeSearch, simplify, type PlaceList } from "./search";

const list = JSON.parse(gunzipSync(readFileSync("public/search.bin")).toString()) as PlaceList;
const search = makeSearch(list);
const first = (typed: string) => {
  const match = search(typed)[0];
  return match && [match.name, match.region].filter(Boolean).join(", ");
};

test.each([
  ["denv", "Denver, Colorado"],
  ["paris", "Paris, France"],
  ["Paris, TX", "Paris, Texas"],
  ["paris texas", "Paris, Texas"],
  ["springfield ill", "Springfield, Illinois"],
  ["sao paulo", "São Paulo, Brazil"],
  ["lodz", "Łódź, Poland"],
  ["cote d'ivoire", "Côte d’Ivoire"],
  ["new york", "New York"],
  ["japan", "Japan"],
  ["colorado", "Colorado"],
  ["st louis", "St. Louis, Missouri"],
  ["bavaria", "Bavaria, Germany"],
  ["normandy france", "Normandy, France"],
  ["punjab pakistan", "Punjab, Pakistan"],
])("%s finds %s", (typed, expected) => expect(first(typed)).toBe(expected));

test("nothing typed, or nonsense, finds nothing", () => {
  expect(search("  ")).toEqual([]);
  expect(search("xqzzy")).toEqual([]);
  expect(simplify("L'Aquila")).toBe("laquila");
});

test("regions don't push cities away", () => {
  expect(search("sao paulo").slice(0, 2).map(({ place }) => place)).toEqual([undefined, "BR-SAOPAULO"]);
  expect(search("tusc").map(({ name }) => name)).toContain("Tuscany");
  expect(first("tusc")).toBe("Tuscaloosa, Alabama");
});

test("a country's box leaves out its far islands", () => {
  const [, west, east, south, north] = list.areas.find(([name]) => name === "United States")!;
  expect(west).toBeGreaterThan(-125);
  expect(east).toBeLessThan(-66);
  expect([Math.round(south), Math.round(north)]).toEqual([26, 48]);
});
