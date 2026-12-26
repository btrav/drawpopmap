import { expect, test } from "vitest";
import { about, describe } from "./result";

const us = (population: number, low = population, high = population) => ({
  population,
  low,
  high,
  tilesLoaded: 0,
  tilesApproximated: 0,
});

test("US results are exact, with or without the world grid", () => {
  const expected = {
    title: "1,476,088 people",
    lines: [
      "2020 Census. Between 1,475,001 and 1,477,300, depending on where people live in the blocks your line cuts through.",
    ],
  };
  const denver = us(1_476_088.2, 1_475_001, 1_477_299.4);
  expect(describe(denver)).toEqual(expected);
  expect(describe(denver, 0)).toEqual(expected);
  expect(describe(us(5_773_714))).toEqual({ title: "5,773,714 people", lines: ["2020 Census."] });
  expect(describe(us(1)).title).toBe("1 person");
});

test("estimates are rounded to two digits", () => {
  expect(about(1_290_904)).toBe("1.3 million");
  expect(about(996_000)).toBe("1 million");
  expect(about(23_456_789)).toBe("23 million");
  expect(about(7_505_009_980)).toBe("7.5 billion");
  expect(about(284_302)).toBe("280,000");
  expect(about(1234)).toBe("1,200");
  expect(about(104)).toBe("100");
});

test("an estimate says what it is and how far off it may be", () => {
  const { title, lines } = describe(us(0), 1_290_904);
  expect(title).toBe("About 1.3 million people");
  expect(lines).toEqual([
    "2020 estimate, not a census count.",
    "Estimates like this are typically off by 5%, sometimes 15% or more, going by our US tests.",
  ]);
});

test("weak estimates carry a warning, and the weakest give no number", () => {
  expect(describe(us(0), 10_000).lines.join()).not.toContain("weak");
  expect(describe(us(0), 9999).lines.join()).toContain("weak");
  const few = describe(us(0), 42);
  expect(few.title).toBe("Fewer than 100 people");
  expect(few.lines.join()).toContain("weak");
  expect(few.lines.join()).not.toContain("%");
});

test("a mixed shape lists each part, and its total is no more exact than the estimate", () => {
  const { title, lines } = describe(us(498_945), 1_290_904);
  expect(title).toBe("About 1.8 million people");
  expect(lines[0]).toBe("US states: 498,945 (2020 Census)");
  expect(lines[1]).toBe("Elsewhere: about 1.3 million (2020 estimate)");
  expect(describe(us(810_071), 284_302).title).toBe("About 1.09 million people");
  expect(describe(us(8_000_123), 304).title).toBe("About 8,000,430 people");
  expect(describe(us(500), 31).title).toBe("About 530 people");
  expect(describe(us(500), 31).lines[1]).toBe("Elsewhere: fewer than 100 (2020 estimate)");
});

test("a sentence about the shape comes first", () => {
  const intro = "Within 10 km of the center.";
  expect(describe(us(5), undefined, intro).lines[0]).toBe(`${intro} 2020 Census.`);
  expect(describe(us(0), 5000, intro).lines[0]).toBe(`${intro} 2020 estimate, not a census count.`);
  expect(describe(us(5), 5000, intro).lines[0]).toBe(intro);
});

test("open sea and empty land have nobody", () => {
  expect(describe(us(0), 0)).toEqual({ title: "0 people", lines: ["Nobody is recorded as living here."] });
  // Without the world grid, we can't tell.
  expect(describe(us(0))).toEqual({ title: "0 people", lines: ["2020 Census."] });
});
