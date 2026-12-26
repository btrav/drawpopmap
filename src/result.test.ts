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
    brief: "2020 Census, between 1,475,001 and 1,477,300",
    lines: [
      "The count is between 1,475,001 and 1,477,300, depending on where people live in the blocks your line cuts through. Those are the extremes. The truth is usually much closer to the main number.",
    ],
  };
  const denver = us(1_476_088.2, 1_475_001, 1_477_299.4);
  expect(describe(denver)).toEqual(expected);
  expect(describe(denver, 0)).toEqual(expected);
  expect(describe(us(5_773_714))).toEqual({ title: "5,773,714 people", brief: "2020 Census", lines: [] });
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
  expect(describe(us(0), 1_290_904)).toEqual({
    title: "About 1.3 million people",
    brief: "2020 estimate, typically off by 10%",
    lines: [
      "Not a census count. Estimates like this are typically off by 10%, and 1 in 10 is off by 25% or more, going by our US tests.",
    ],
  });
});

test("weak estimates carry a warning, and the weakest give no number", () => {
  expect(describe(us(0), 10_000).lines.join()).not.toContain("weak");
  expect(describe(us(0), 9999).lines.join()).toContain("weak");
  const few = describe(us(0), 42);
  expect(few.title).toBe("Fewer than 100 people");
  expect(few.lines.join()).toContain("weak");
  expect(few.brief).toBe("Weak 2020 estimate");
  expect(few.lines.join()).not.toContain("%");
});

test("a mixed shape lists each part, and its total is no more exact than the estimate", () => {
  const { title, brief, lines } = describe(us(498_945, 490_000, 510_000), 1_290_904);
  expect(title).toBe("About 1.8 million people");
  expect(brief).toBe("498,945 in the US, about 1.3 million elsewhere");
  expect(lines[0]).toContain("2020 Census. It is between 490,000 and 510,000, depending");
  expect(lines[1]).toContain("typically off by 10%");
  expect(describe(us(498_945), 1_290_904).lines[0]).toBe("The US part is from the 2020 Census.");
  expect(describe(us(810_071), 284_302).title).toBe("About 1.09 million people");
  expect(describe(us(8_000_123), 304).title).toBe("About 8,000,430 people");
  expect(describe(us(500), 31).title).toBe("About 530 people");
  expect(describe(us(500), 31).brief).toBe("500 in the US, fewer than 100 elsewhere");
});

test("an empty result doesn't claim too much", () => {
  const nobody = describe(us(0), 0);
  expect(nobody.title).toBe("Nobody recorded here");
  expect(nobody.brief).toContain("can be missing");
  expect(describe({ ...us(0), tilesLoaded: 1 }, 0).title, "a park in Denver").toBe("0 people");
  // Without the world grid, only the Census speaks.
  expect(describe(us(0))).toEqual({ title: "0 people", brief: "2020 Census", lines: [] });
});
