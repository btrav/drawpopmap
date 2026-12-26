import { expect, test } from "vitest";
import { COUNTRIES, US_PLACES } from "./places";
import { COUNTED, EXAMPLES } from "./examples";
import { readLink } from "./link";

const people = (label: string) =>
  COUNTED[EXAMPLES.find((example) => example.label === label)!.link]!.map(({ us, world }) => us.population + (world ?? 0));
const place = (name: string) =>
  Number(`${US_PLACES}\n${COUNTRIES}`.split("\n").find((row) => row.startsWith(`${name}|`))!.split("|")[1]);

test("every example opens and has its numbers", () => {
  expect(Object.keys(COUNTED)).toEqual(EXAMPLES.map(({ link }) => link)); // If not: npm run examples
  for (const { link } of EXAMPLES) expect(readLink(link)?.shapes.length).toBe(COUNTED[link]!.length);
});

test("what the examples say is true", () => {
  expect(people("Half of humanity")[0]! / 7_836_459_261).toBeCloseTo(0.5, 1);
  expect(Math.round((people("Along the Nile")[0]! / place("Egypt")) * 100)).toBeGreaterThanOrEqual(96);
  expect(people("The Outback")[0]).toBeLessThan(place("Salt Lake City, Utah"));
  const [city, west] = people("LA vs. the West") as [number, number];
  expect(city).toBeGreaterThan(west);
});
