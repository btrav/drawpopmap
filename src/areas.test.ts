import { expect, test } from "vitest";
import { overlapNote, sideBySide, type Area } from "./areas";

const area = (name: string, people: number, isEstimate = false, x = 0): Area => ({
  name,
  people,
  isEstimate,
  ring: [x, 0, x + 1000, 0, x + 1000, 1000, x, 1000],
});

test("two areas are related by how many times as many people one has", () => {
  expect(sideBySide([area("Work", 1000), area("Home", 2500)])).toBe("Home has about 2.5 times as many people as Work");
  expect(sideBySide([area("A", 40_000), area("B", 2000)])).toBe("A has about 20 times as many people as B");
});

test("a difference that errors could explain counts as the same", () => {
  expect(sideBySide([area("A", 1000), area("B", 1030)])).toBe("A and B have about the same number of people");
  expect(sideBySide([area("A", 100_000, true), area("B", 120_000)])).toContain("about the same");
  expect(sideBySide([area("A", 100_000), area("B", 120_000)])).toContain("1.2 times");
});

test("nothing is said when it would mean little", () => {
  expect(sideBySide([area("A", 1000), area("B", 0)])).toBeUndefined();
  expect(sideBySide([area("A", 50_000), area("B", 300, true)])).toBeUndefined();
  expect(sideBySide([area("A", 1000)])).toBeUndefined();
  expect(sideBySide([area("A", 1), area("B", 2), area("C", 3)])).toBeUndefined();
});

test("overlapping areas are pointed out", () => {
  const [a, b, c] = [area("A", 1), area("B", 1, false, 500), area("C", 1, false, 1200)];
  expect(overlapNote([a, c])).toBeUndefined();
  expect(overlapNote([a, b])).toBe("A and B overlap, so some people are counted in both.");
  expect(overlapNote([a, b, c])).toContain("more than once");
});
