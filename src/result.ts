import type { Count } from "./count/count";

export interface Result {
  title: string;
  /** Lines of explanation, each its own paragraph. */
  lines: string[];
}

/**
 * How far off world estimates were in a test: from this many people up, the typical error in
 * percent, and the error that 1 in 10 went past.
 *
 * We made our own estimates for the US the way the grid's makers do where census data is coarse,
 * by spreading state totals over buildings, then compared 1,000 circles with block counts. The
 * number of people shown predicted the error better than the size of the circle did.
 */
export const ERRORS = [
  { people: 1_000_000, typical: 5, bad: 15 },
  { people: 100_000, typical: 15, bad: 35 },
  { people: 10_000, typical: 20, bad: 55 },
  { people: 1000, typical: 30, bad: 70 },
  { people: 100, typical: 40, bad: 100 },
];
/** Estimates below this are called weak. */
const WEAK = 10_000;
/** Estimates below this don't deserve a number. */
const TOO_FEW = 100;

const exact = (people: number) => Math.round(people).toLocaleString("en-US");
const people = (count: string) => `${count} ${count === "1" ? "person" : "people"}`;

/** The last digit an estimate can vouch for: two digits in all, but never under ten people. */
const stepOf = (estimate: number) => Math.max(10, 10 ** (Math.floor(Math.log10(estimate)) - 1));

/** Round to `step`, and write large numbers as "1.3 million". */
export function about(count: number, step = stepOf(count)): string {
  const rounded = Math.round(count / step) * step;
  for (const [size, name] of [[1e9, "billion"], [1e6, "million"]] as const) {
    if (rounded >= size && step >= size / 1000) {
      const digits = Math.max(0, Math.round(Math.log10(size / step)));
      return `${(rounded / size).toLocaleString("en-US", { maximumFractionDigits: digits })} ${name}`;
    }
  }
  return rounded.toLocaleString("en-US");
}

/** Whether the world grid adds anyone to the number shown. */
export const hasEstimate = (world: number | undefined): world is number => world !== undefined && world >= 0.5;

/**
 * What to show for the people counted in US blocks and, if it was asked, in the world grid.
 * `intro` is a sentence about the shape itself.
 */
export function describe(us: Count, world?: number, intro = ""): Result {
  const introduce = (line: string) => (intro ? `${intro} ${line}` : line);
  if (!hasEstimate(world)) {
    const lowest = Math.floor(us.low + 1e-6);
    const highest = Math.ceil(us.high - 1e-6);
    const title = people(exact(us.population));
    if (world !== undefined && highest === 0) return { title, lines: [introduce("Nobody is recorded as living here.")] };
    const range = `Between ${exact(lowest)} and ${exact(highest)}, depending on where people live in the blocks your line cuts through.`;
    return { title, lines: [introduce(`2020 Census.${highest > lowest ? ` ${range}` : ""}`)] };
  }

  const found = ERRORS.find((e) => world >= e.people);
  const number = found ? `About ${about(world)}` : `Fewer than ${TOO_FEW}`;
  const size = found && `typically off by ${found.typical}%, sometimes ${found.bad}% or more, going by our US tests.`;
  const trust =
    world >= WEAK
      ? `Estimates like this are ${size}`
      : `This is a weak estimate, because it covers few people.${size ? ` Ones like it are ${size}` : ""}`;
  if (us.population < 0.5) {
    return { title: `${number} people`, lines: [introduce("2020 estimate, not a census count."), trust] };
  }
  return {
    title: `About ${about(us.population + world, stepOf(world))} people`,
    lines: [
      ...(intro ? [intro] : []),
      `US states: ${exact(us.population)} (2020 Census)`,
      `Elsewhere: ${number.toLowerCase()} (2020 estimate)`,
      trust,
    ],
  };
}
