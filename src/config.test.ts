import { expect, test } from "vitest";
import { OPENING_BOUNDS } from "./config";

test.each([
  ["Cape Alava, WA", -124.73, 48.16],
  ["Key West, FL", -81.78, 24.55],
  ["Lubec, ME", -66.95, 44.82],
  ["Northwest Angle, MN", -95.15, 49.38],
])("opening view includes %s", (_name, lng, lat) => {
  const [west, south, east, north] = OPENING_BOUNDS;
  expect(lng).toBeGreaterThan(west);
  expect(lng).toBeLessThan(east);
  expect(lat).toBeGreaterThan(south);
  expect(lat).toBeLessThan(north);
});
