import { expect, test } from "vitest";
import { circleOutline, roundRadius } from "./circle";

/** Center, meters, bearing, then the right answer from the PROJ library. */
const KNOWN = [
  [-80.19, 25.76, 16093.44, 0, -80.19, 25.90526675],
  [-80.19, 25.76, 16093.44, 45, -80.076467713, 25.862675121],
  [-80.19, 25.76, 16093.44, 90, -80.02957946, 25.759911617],
  [-80.19, 25.76, 16093.44, 200, -80.244804517, 25.623480955],
  [-80.19, 25.76, 16093.44, 300, -80.329012931, 25.832567353],
  [-149.9, 61.2, 160934.4, 0, -149.9, 62.644079615],
  [-149.9, 61.2, 160934.4, 45, -147.713279057, 62.204018342],
  [-149.9, 61.2, 160934.4, 90, -146.908903695, 61.166961142],
  [-149.9, 61.2, 160934.4, 200, -150.881609613, 59.839033903],
  [-149.9, 61.2, 160934.4, 300, -152.551576271, 61.896658024],
  [-179.1, 51.9, 100000, 0, -179.1, 52.798682731],
  [-179.1, 51.9, 100000, 45, -178.058016575, 52.53091867],
  [-179.1, 51.9, 100000, 90, -177.647357762, 51.891034171],
  [-179.1, 51.9, 100000, 200, -179.587780484, 51.054362822],
  [-179.1, 51.9, 100000, 300, 179.629232004, 52.342552684],
  [-98, 39, 1609344, 0, -98.0, 53.478275164],
  [-98, 39, 1609344, 45, -82.635837491, 48.31448012],
  [-98, 39, 1609344, 90, -79.670527955, 37.543381688],
  [-98, 39, 1609344, 200, -103.412790919, 25.229409256],
  [-98, 39, 1609344, 300, -115.7601531, 44.957792932],
  [-155.5, 19.6, 804.672, 0, -155.5, 19.607268984],
  [-155.5, 19.6, 804.672, 45, -155.494576178, 19.605139867],
  [-155.5, 19.6, 804.672, 90, -155.492329801, 19.599999837],
  [-155.5, 19.6, 804.672, 200, -155.502623252, 19.593169365],
  [-155.5, 19.6, 804.672, 300, -155.506642737, 19.60363437],
] as const;

test("the edge is at the true ground distance, from Florida to Alaska", () => {
  for (const [lng, lat, meters, bearing, wantLng, wantLat] of KNOWN) {
    const outline = circleOutline({ center: [lng, lat], radius: meters / 1000, unit: "km" })!;
    const [gotLng, gotLat] = outline[bearing]!;
    // A hundred-millionth of a degree is about a millimeter.
    expect(Math.abs(((gotLng - wantLng + 540) % 360) - 180)).toBeLessThan(2e-8);
    expect(Math.abs(gotLat - wantLat)).toBeLessThan(2e-8);
  }
});

test("a circle across the 180 degree line stays in one piece", () => {
  const outline = circleOutline({ center: [-179.1, 51.9], radius: 100, unit: "km" })!;
  const lngs = outline.map(([lng]) => lng);
  expect(Math.min(...lngs)).toBeLessThan(-180);
  expect(Math.max(...lngs)).toBeLessThan(-177);
});

test("a circle that would reach a pole is refused", () => {
  expect(circleOutline({ center: [-98, 39], radius: 4000, unit: "miles" })).toBeUndefined();
  expect(circleOutline({ center: [-98, 39], radius: 3000, unit: "miles" })).toBeDefined();
});

test("dragged radiuses are rounded to readable numbers", () => {
  expect([0.4167, 7.3421, 99.94, 128.4].map(roundRadius)).toEqual([0.42, 7.3, 99.9, 128]);
});
