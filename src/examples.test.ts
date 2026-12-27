import { expect, test } from "vitest";
import { COUNTRIES, US_PLACES } from "./places";
import { COUNTED, EXAMPLES } from "./examples";
import { areaOf } from "./ground";
import { readLink } from "./link";
import { outlineOf } from "./shape";

const people = (label: string) =>
  COUNTED[EXAMPLES.find((example) => example.label === label)!.link]!.map(({ us, world }) => us.population + (world ?? 0));
const size = (label: string) => areaOf(outlineOf(readLink(EXAMPLES.find((example) => example.label === label)!.link)!.shapes[0]!)!);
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

  const everyone = 7_836_473_571;
  const us = 331_449_281; // Without Puerto Rico.
  const boston = "Boston to DC";
  expect(us / people(boston)[0]!).toBeCloseTo(7, 0);
  expect(size(boston) / 9.15e12).toBeCloseTo(0.01, 2);
  const canada = COUNTED[EXAMPLES.find(({ label }) => label === "Half of Canada")!.link]![0]!;
  expect(canada.world! / place("Canada")).toBeGreaterThan(0.5); // Without Detroit.
  expect(people("One crowded island")[0]).toBeGreaterThan(145_900_000); // The UN's highest figure for Russia.
  expect(people("The Ganges plain")[0]! / us).toBeGreaterThan(2);
  expect(size("The Ganges plain") / 6.96e11).toBeCloseTo(1, 1); // Texas, with its waters.
  expect(people("Packed Dhaka")[0]).toBeGreaterThan(5_830_000); // Denmark.
  expect(everyone / people("South of the equator")[0]!).toBeCloseTo(7.5, 0);
  expect(people("Point Nemo")[0]).toBe(0);
});
