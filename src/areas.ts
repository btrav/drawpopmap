import { overlap } from "./overlap";
import { isWithin } from "./pick";

/** One color for each area that can be compared. All are readable as text on white. */
export const COLORS = ["#c2185b", "#1565c0", "#a84300", "#00695c"];
/** The same for the dark theme, readable on near black. */
export const DARK_COLORS = ["#ff6fa3", "#6db5ff", "#ff9d5c", "#4fd0bd"];

export interface Area {
  name: string;
  people: number;
  /** Whether any of the people come from an estimate instead of a count. */
  isEstimate: boolean;
  /** The outline in grid units. */
  ring: number[];
  /** Its code, if it is a state or country. */
  place?: string | undefined;
}

/** Estimates of fewer people than this are too weak to divide by. */
const WEAK = 1000;

/** How two areas relate, such as "Area 1 has 2.5 times as many people as Area 2". */
export function sideBySide(areas: Area[]): string | undefined {
  if (areas.length !== 2) return undefined;
  const [more, fewer] = [...areas].sort((a, b) => b.people - a.people) as [Area, Area];
  if (fewer.people < 1 || (fewer.isEstimate && fewer.people < WEAK)) return undefined;
  const times = more.people / fewer.people;
  const isRough = more.isEstimate || fewer.isEstimate;
  // Estimates are typically off by 10% or more, so a small difference between them means nothing.
  if (times < (isRough ? 1.25 : 1.05)) {
    return `${areas[0]!.name} and ${areas[1]!.name} have about the same number of people`;
  }
  const rounded = times < 10 ? Number(times.toFixed(1)) : Math.round(times);
  return `${more.name} has ${rounded.toLocaleString("en-US")} times as many people as ${fewer.name}`;
}

/** Say so if some people are counted in more than one area. */
export function overlapNote(areas: Area[]): string | undefined {
  const pairs = areas.flatMap((a, i) =>
    areas
      .slice(i + 1)
      .filter((b) => (a.place && b.place ? isWithin(a.place, b.place) : overlap(a.ring, b.ring)))
      .map((b) => [a, b] as const),
  );
  if (!pairs.length) return undefined;
  if (pairs.length > 1) return "Some areas overlap.";
  const [[a, b]] = pairs as [readonly [Area, Area]];
  return `${a.name} and ${b.name} overlap.`;
}
