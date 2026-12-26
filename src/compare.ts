import type { Point } from "./circle";
import { COUNTRIES, US_PLACES } from "./places";
import { about } from "./result";

interface Place {
  name: string;
  people: number;
  at: Point;
}

const read = (list: string): Place[] =>
  list
    .trim()
    .split("\n")
    .map((line) => {
      const [name, people, lng, lat] = line.split("|");
      return { name: name!, people: Number(people), at: [Number(lng), Number(lat)] };
    });
const usPlaces = read(US_PLACES);
const countries = read(COUNTRIES);

/** People on Earth in 2020: the world grid plus the US Census. */
const EVERYONE = 7_505_009_980 + 331_449_281;
/** From here up, a share of everyone says more than a country does. */
const SHARE_FROM = 300_000_000;
/** How far a place may be from the number, as a share of it. */
const CLOSE = 0.1;
/** The same for "about twice as many", which is a weaker comparison and has more places to choose from. */
const CLOSE_MULTIPLE = 0.05;

function isInside([x, y]: Point, outline: Point[]): boolean {
  let inside = false;
  outline.forEach(([x1, y1], i) => {
    const [x2, y2] = outline[(i + 1) % outline.length]!;
    if (y1 > y !== y2 > y && x < x1 + ((y - y1) / (y2 - y1)) * (x2 - x1)) inside = !inside;
  });
  return inside;
}

/**
 * Compare a number of people with a familiar place, such as "About as many people as Hawaii".
 *
 * US counts are compared with official US counts, and estimates with countries added up from the
 * same grid. Places inside the shape are skipped: a shape around Boise shouldn't be compared with Boise.
 */
export function compare(people: number, isEstimate: boolean, outline: Point[]): string | undefined {
  if (people >= EVERYONE / 3) return `About ${Math.round((people / EVERYONE) * 100)}% of everyone on Earth.`;
  if (people >= SHARE_FROM) return `About 1 in ${Math.round(EVERYONE / people)} people on Earth.`;

  // The outline may be drawn on another turn of the globe.
  const isOutside = ({ at: [lng, lat] }: Place) => ![-360, 0, 360].some((turn) => isInside([lng + turn, lat], outline));
  const largestUS = usPlaces.at(-1)!.people;
  const useCountries = isEstimate || people > largestUS * (1 + CLOSE);
  const places = (useCountries ? countries : usPlaces).filter(isOutside);
  const number = (place: Place) => (useCountries ? about(place.people) : place.people.toLocaleString("en-US"));

  for (const [times, words, close] of [
    [1, "as many", CLOSE],
    [2, "twice as many", CLOSE_MULTIPLE],
    [3, "three times as many", CLOSE_MULTIPLE],
  ] as const) {
    const off = (place: Place) => Math.abs(place.people * times - people) / people;
    const best = places.reduce<Place | undefined>((a, b) => (a && off(a) <= off(b) ? a : b), undefined);
    if (best && off(best) <= close) return `About ${words} people as ${best.name} (${number(best)}).`;
  }
  return undefined;
}
