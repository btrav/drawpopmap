import { expect, test } from "vitest";
import { describe, describeDot } from "./result";

const us = (population: number, low = population, high = population, later = 0) => ({
  population,
  low,
  high,
  later,
  tilesLoaded: 0,
  tilesApproximated: 0,
});

const TESTS = (typical: number, bad: number) =>
  `are typically off by ${typical}%, and 1 in 10 is off by ${bad}% or more, going by our US tests.`;

test("a US count comes with its range, with or without the world grid", () => {
  const expected = {
    title: "1,476,088 people",
    lines: [
      "This is from the 2020 Census. It could be anywhere from 1,475,001 to 1,477,300, depending on where people live in the blocks your line cuts through. Those are the extremes. The truth is usually much closer to the main number.",
    ],
  };
  const denver = us(1_476_088.2, 1_475_001, 1_477_299.4);
  expect(describe(denver)).toEqual(expected);
  expect(describe(denver, 0)).toEqual(expected);
  expect(describe(us(5_773_714))).toEqual({ title: "5,773,714 people", lines: ["This is from the 2020 Census."] });
  expect(describe(us(1)).title).toBe("1 person");
});

test("an estimate shows its number, and says how far off it may be in the details", () => {
  expect(describe(us(0), 1_290_904.4)).toEqual({
    title: "1,290,904 people",
    lines: [`This is a 2020 estimate, not a census count. Estimates like this ${TESTS(10, 25)}`],
  });
});

test("weak estimates say so", () => {
  expect(describe(us(0), 10_000).lines.join()).not.toContain("weak");
  expect(describe(us(0), 9999).lines.join()).toContain(`weak one, because it covers few people. Ones like it ${TESTS(30, 70)}`);
  const few = describe(us(0), 42);
  expect(few.title).toBe("42 people");
  expect(few.lines.join()).toContain("weak");
  expect(few.lines.join()).not.toContain("%");
});

test("a shape across the border adds up, and lists each part", () => {
  const { title, lines } = describe(us(498_944.6, 490_000, 510_000), 1_290_903.7);
  expect(title).toBe("1,789,849 people");
  expect(lines[0]).toContain("In the US: 498,945, from the 2020 Census. It could be anywhere from 490,000 to 510,000");
  expect(lines[1]).toContain("Elsewhere: 1,290,904, a 2020 estimate and not a census count.");
});

test("an empty result doesn't claim too much", () => {
  const nobody = describe(us(0), 0);
  expect(nobody.title).toBe("Nobody recorded here");
  expect(nobody.lines.join()).toContain("can be missing");
  expect(describe({ ...us(0), tilesLoaded: 1 }, 0).title, "a park in Denver").toBe("0 people");
});

test("the July 2025 estimate is labelled, and only for the US", () => {
  const lines = (now: number, world?: number) => describe(us(1000, 1000, 1000, now), world).lines;
  expect(lines(1034)).toEqual(["This is from the 2020 Census.", "July 2025 estimate: 1,034, up 3.4%."]);
  expect(lines(979)[1]).toBe("July 2025 estimate: 979, down 2.1%.");
  expect(lines(1000.2)[1]).toBe("July 2025 estimate: 1,000.");
  expect(lines(1034, 5000)[1]).toBe("July 2025 estimate for the US part: 1,034, up 3.4%.");
  expect(lines(0)).toHaveLength(1);
});

test("a dot says how many people it stands for, with two digits if it is rough", () => {
  expect(describeDot(12_345.6, false)).toBe("12,346 people");
  expect(describeDot(12_345.6, true)).toBe("12,000 people");
  expect(describeDot(99_700, true)).toBe("100,000 people");
  expect(describeDot(7.4, true)).toBe("7 people");
  expect(describeDot(0.2, false)).toBe("1 person");
});
