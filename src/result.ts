import type { Count } from "./count/count";

/** The people in one area: in US blocks, in the world grid, and the versions of both that were used. */
export interface Counts {
  us: Count;
  world?: number | undefined;
  versions: (string | null | undefined)[];
}

export interface Result {
  /** The number alone. How far to trust it is a tap away, so that the answer comes first. */
  title: string;
  /** Where the number is from and how far to trust it, each its own paragraph. */
  lines: string[];
}

/**
 * How far off world estimates were in a test: from this many people up, the typical error in
 * percent, and the error that 1 in 10 went past.
 *
 * We made our own estimates for the US the way the grid's makers do where census data is coarse,
 * by spreading state totals over buildings, then compared 1,000 circles with block counts. The
 * number of people shown predicted the error better than the size of the circle did, except from
 * a million up. There, circles up to 50 km did much worse than ones as big as a state, so that row
 * is for those alone (59 circles: 12% and 26%).
 */
export const ERRORS = [
  { people: 1_000_000, typical: 10, bad: 25 },
  { people: 100_000, typical: 15, bad: 35 },
  { people: 10_000, typical: 20, bad: 55 },
  { people: 1000, typical: 30, bad: 70 },
  { people: 100, typical: 40, bad: 100 },
];
/** Estimates below this are called weak. */
const WEAK = 10_000;

const exact = (people: number) => Math.round(people).toLocaleString("en-US");
const people = (count: string) => `${count} ${count === "1" ? "person" : "people"}`;

/** The people that a dot on the map stands for. A rough number gets two digits, so it doesn't look exact. */
export function describeDot(count: number, isRough: boolean): string {
  const step = isRough ? 10 ** Math.max(0, Math.floor(Math.log10(count)) - 1) : 1;
  return people(exact(Math.max(1, Math.round(count / step) * step)));
}

/** Whether the world grid adds anyone to the number shown. */
export const hasEstimate = (world: number | undefined): world is number => world !== undefined && world >= 0.5;

/** What to show for a whole state or country. */
export function describePlace({ us, world }: Counts): Result {
  if (us.population) return { ...describe(us), lines: [`This is the official 2020 Census count.`, ...describe(us).lines.slice(1)] };
  const people2020 = world ?? 0;
  if (people2020 < 1) return describe(us, 0);
  return {
    title: people(exact(people2020)),
    lines: ["This is a 2020 estimate, not a census count. It is based on UN figures for whole countries."],
  };
}

const CUT = "depending on where people live in the blocks your line cuts through";
const EXTREMES = "Those are the extremes. The truth is usually much closer to the main number.";

/**
 * What to show for the people counted in US blocks and, if it was asked, in the world grid.
 */
export function describe(us: Count, world?: number): Result {
  const lowest = Math.floor(us.low + 1e-6);
  const highest = Math.ceil(us.high - 1e-6);
  const range = highest > lowest ? ` It could be anywhere from ${exact(lowest)} to ${exact(highest)}, ${CUT}. ${EXTREMES}` : "";
  const growth = (us.later / us.population - 1) * 100;
  const change = growth >= 0.05 ? `, up ${growth.toFixed(1)}%` : growth <= -0.05 ? `, down ${(-growth).toFixed(1)}%` : "";
  const later = us.later >= 0.5 && us.population >= 0.5 ? [`July 2025 estimate${hasEstimate(world) ? " for the US part" : ""}: ${exact(us.later)}${change}.`] : [];
  if (!hasEstimate(world)) {
    // Among US homes, an empty shape is empty. Anywhere else, the data may have missed someone.
    if (world !== undefined && highest === 0 && !us.tilesLoaded) {
      return { title: "Nobody recorded here", lines: ["Outside the US, small settlements can be missing from the data."] };
    }
    return { title: people(exact(us.population)), lines: [`This is from the 2020 Census.${range}`, ...later] };
  }

  const found = ERRORS.find((e) => world >= e.people);
  const size =
    found && `are typically off by ${found.typical}%, and 1 in 10 is off by ${found.bad}% or more, going by our US tests.`;
  const trust =
    world >= WEAK
      ? `Estimates like this ${size}`
      : `It is a weak one, because it covers few people.${size ? ` Ones like it ${size}` : ""}`;
  if (us.population < 0.5) {
    return { title: people(exact(world)), lines: [`This is a 2020 estimate, not a census count. ${trust}`] };
  }
  const [counted, estimated] = [Math.round(us.population), Math.round(world)];
  return {
    title: people(exact(counted + estimated)),
    lines: [
      `In the US: ${exact(counted)}, from the 2020 Census.${range}`,
      ...later,
      `Elsewhere: ${exact(estimated)}, a 2020 estimate and not a census count. ${trust}`,
    ],
  };
}
