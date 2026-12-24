import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { BASE_STYLE_URL } from "./config";

test("the page preloads the map style that the map asks for", () => {
  expect(readFileSync("index.html", "utf8")).toContain(`<link rel="preload" href="${BASE_STYLE_URL}" `);
});
