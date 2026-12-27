import { readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, test } from "vitest";
import { signedArea } from "./count/area";
import { toGrid } from "./count/count";
import { areaOf } from "./ground";
import { readLink, writeLink } from "./link";
import { distanceTo, holds, isWithin, nearbyFiles, readPlaces, type Place, type PlaceFile, type PlaceIndex } from "./pick";
import { describePlace } from "./result";

const read = <T>(name: string) => JSON.parse(gunzipSync(readFileSync(`public/places/${name}`)).toString()) as T;
const index = read<PlaceIndex>("index.bin");
const files = new Map(
  readdirSync("public/places")
    .filter((name) => name !== "index.bin")
    .map((name) => [name.replace(".bin", ""), readPlaces(read<PlaceFile>(name))]),
);
const places = new Map([...files.values()].flat().map((place) => [place.id, place]));
const people = ({ counts: { us, world } }: Place) => us.population + (world ?? 0);

test("the numbers add up to official counts and to the world grid", () => {
  const states = [...places.values()].filter(({ id }) => id.startsWith("US-"));
  expect(states).toHaveLength(51);
  expect(states.reduce((sum, state) => sum + people(state), 0)).toBe(331_449_281);
  expect(people(places.get("US")!)).toBe(331_449_281);
  expect(people(places.get("US-TX")!)).toBe(29_145_505);
  expect(people(places.get("PR")!)).toBe(3_285_874);
  const world = [...places.values()].reduce((sum, { id, counts }) => sum + (id.includes("-") ? 0 : (counts.world ?? 0)), 0);
  // All but three tiny countries. See pipeline/pick.py.
  expect(world).toBeGreaterThan(7_501_738_416 - 70_000);
  expect(world).toBeLessThan(7_501_738_416);
});

test("regions add up to their country", () => {
  for (const [code, inside] of files) {
    if (code === "US" || inside.length === 1) continue;
    const regions = inside.filter(({ id }) => id.startsWith(`${code}-`));
    expect(regions).toHaveLength(inside.length - 1);
    const sum = regions.reduce((total, region) => total + people(region), 0);
    // Baikonur is in Kazakhstan but in none of its regions, for example.
    expect(Math.abs(sum - people(places.get(code)!)), code).toBeLessThan(code === "KZ" ? 80_000 : 600);
  }
});

test("regions are close to their official counts", () => {
  const official: [string, number][] = [
    ["GN-CONAKRY", 1.66], // Natural Earth draws it in the sea.
    ["MX-STATEOFMEXICO", 16.99], // The grid itself has too few people in Mexico City, next to it.
    ["DE-BAVARIA", 13.14],
    ["DE-BERLIN", 3.66],
    ["FR-NORMANDY", 3.33],
    ["FR-ILEDEFRANCE", 12.27],
    ["ES-MADRID", 6.75],
    ["IT-SICILY", 4.83],
    ["GB-SCOTLAND", 5.47],
    ["JP-TOKYO", 14.05],
    ["JP-HOKKAIDO", 5.22],
    ["CA-ONTARIO", 14.22],
    ["CA-PRINCEEDWARDISLAND", 0.154],
    ["AU-TASMANIA", 0.558],
    ["BR-SAOPAULO", 44.41],
    ["CN-GUANGDONG", 126.01],
    ["TR-ISTANBUL", 15.46],
    ["KR-SEOUL", 9.59],
    ["CH-BASELSTADT", 0.196],
    ["PL-MASOVIA", 5.51],
    ["CL-SANTIAGOMETROPOLITANREGION", 7.11],
  ];
  const off = official.map(([id, millions]) => [id, people(places.get(id)!) / 1e6 / millions] as const);
  expect(off.filter(([, ratio]) => Math.abs(ratio - 1) > 0.12)).toEqual([]);
});

test("outlines have the right size and come out in one piece", () => {
  for (const place of places.values()) {
    if (place.km2 < 20_000) continue; // Leaving out specks matters more there.
    const joined = areaOf(place.outline) / 1e6;
    expect(Math.abs(joined / place.km2 - 1), place.name).toBeLessThan(0.03);
    const parts = place.parts.flat().reduce((sum, ring) => sum + signedArea(ring.flatMap(([lng, lat]) => toGrid(lng, lat))), 0);
    expect(parts).toBeGreaterThan(0);
    const middle = (place.frame[0]![0] + place.frame[1]![0]) / 2;
    expect(Math.abs(middle), place.name).toBeLessThanOrEqual(180);
  }
});

const at = (lng: number, lat: number) =>
  nearbyFiles(index, [lng, lat])
    .flatMap((name) => files.get(name)!)
    .filter((place) => holds(place, [lng, lat]))
    .map(({ id }) => id)
    .sort();

test("spots are in the right places", () => {
  expect(at(-105, 39.7)).toEqual(["US", "US-CO"]);
  expect(at(-77.036, 38.9)).toEqual(["US", "US-DC"]);
  expect(at(-66.2, 18.2)).toEqual(["PR"]);
  expect(at(2.35, 48.86)).toEqual(["FR", "FR-ILEDEFRANCE"]);
  expect(at(-52.7, 4.2)).toEqual(["FR", "FR-FRENCHGUIANA"]);
  expect(at(-149.9, 61.2)).toEqual(["US", "US-AK"]);
  expect(at(173.2, 52.9)).toEqual(["US", "US-AK"]); // Attu, past the 180 degree line
  expect(at(-173, 66.5)).toEqual(["RU", "RU-CHUKOTKA"]); // Past it the other way
  expect(at(28.2, -29.5)).toEqual(["LS", "LS-THABATSEKA"]); // Not South Africa, which goes all around it
  expect(at(178, -17.8)).toEqual(["FJ", "FJ-CENTRAL"]);
  expect(at(2.35 + 720, 48.86)).toEqual(["FR", "FR-ILEDEFRANCE"]); // After scrolling round the globe
  expect(at(-30, 40)).toEqual([]);
  expect(at(12.4534, 41.9033)).not.toContain("VA");
});

test("links hold a place by its code", () => {
  const link = writeLink([{ place: "US-TX" }, { place: "FR" }], "abc");
  expect(link).toBe("#p=US-TX&p=FR&v=abc");
  expect(readLink(link)?.shapes).toEqual([{ place: "US-TX" }, { place: "FR" }]);
  expect(readLink("#p=../../x&v=abc")).toBeUndefined();
});

test("states overlap their country and not each other", () => {
  expect(isWithin("US", "US-TX")).toBe(true);
  expect(isWithin("US-TX", "US-OK")).toBe(false);
  expect(isWithin("US", "UY")).toBe(false);
  expect(isWithin("PY-SAN", "PY-SANPEDRO")).toBe(false);
});

test("words say where the number is from", () => {
  expect(describePlace(places.get("US-TX")!.counts)).toMatchObject({
    title: "29,145,505 people",
    lines: ["This is the official 2020 Census count.", expect.stringContaining("July 2025 estimate: 31,709,821")],
  });
  expect(describePlace(places.get("FR")!.counts).lines[0]).toContain("2020 estimate");
  expect(describePlace(places.get("BRT")!.counts).title).toBe("Nobody recorded here");
});

test("the distance to a place is right", () => {
  const colorado = places.get("US-CO")!;
  expect(distanceTo(colorado, [-101.05, 39])).toBeCloseTo(1, 1);
  expect(distanceTo(colorado, [-105 + 360, 42])).toBeCloseTo(1 / Math.cos((42 * Math.PI) / 180), 1);
});
