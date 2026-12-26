import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { ERRORS } from "./result";

test("the page's error table matches the figures shown with results", () => {
  const page = readFileSync("how-we-count.html", "utf8");
  const rows = [...page.matchAll(/<tr><td>([\d,]+)\+<\/td><td>(\d+)%<\/td><td>(\d+)%<\/td><\/tr>/g)];
  expect(rows.map(([, people, typical, bad]) => [Number(people!.replaceAll(",", "")), Number(typical), Number(bad)])).toEqual(
    ERRORS.map(({ people, typical, bad }) => [people, typical, bad]),
  );
});
