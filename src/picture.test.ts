import { expect, test } from "vitest";
import { wrap } from "./picture";

test("text goes on as many lines as it needs, and long words keep a line of their own", () => {
  const measure = (text: string) => text.length;
  expect(wrap("498,169 people", 20, measure)).toEqual(["498,169 people"]);
  expect(wrap("Area 1 has 3 times as many people", 12, measure)).toEqual(["Area 1 has 3", "times as", "many people"]);
  expect(wrap("a verylongname b", 5, measure)).toEqual(["a", "verylongname", "b"]);
});
