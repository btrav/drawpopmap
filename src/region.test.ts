import { expect, test } from "vitest";
import { nearUS, regionOf } from "./region";
import { ZONES } from "./zones";

test("the time zone sets where the map starts and its units", () => {
  expect(regionOf("Europe/Paris")).toEqual({ center: [2, 49], unit: "km", areaUnit: "km" });
  expect(regionOf("Asia/Calcutta")).toEqual(regionOf("Asia/Kolkata"));
  expect(regionOf("America/Argentina/Buenos_Aires")).toEqual({ center: [-58, -35], unit: "km", areaUnit: "km" });
  expect(regionOf("Europe/London")).toEqual({ center: [0, 52], unit: "miles", areaUnit: "km" });
});

test("US and unknown time zones get the usual US view", () => {
  for (const zone of ["America/Denver", "Pacific/Honolulu", "America/Indiana/Knox"]) expect(regionOf(zone)).toEqual({ unit: "miles", areaUnit: "miles" });
  for (const zone of ["UTC", "Etc/GMT+5", "Europe/", "toString/x", "", undefined]) expect(regionOf(zone)).toEqual({ unit: "miles", areaUnit: "km" });
});

test("every time zone in the table can be read", () => {
  for (const [area, cities] of Object.entries(ZONES)) {
    for (const city of cities.split(" ")) {
      const { center } = regionOf(`${area}/${city.split(":")[0]}`);
      if (city.endsWith("u")) expect(center).toBeUndefined();
      else expect(Math.abs(center![0]) <= 180 && Math.abs(center![1]) <= 90).toBe(true);
    }
  }
});

test("US data is only wanted for shapes that may touch the US", () => {
  expect(nearUS([-105.2, 39.6, -104.8, 39.9])).toBe(true);
  expect(nearUS([-117.2, 32.4, -116.9, 32.7])).toBe(true);
  expect(nearUS([2, 48, 3, 49])).toBe(false);
  expect(nearUS([-66.5, 18, -65.5, 18.6])).toBe(true);
  expect(nearUS([-65.1, 18.2, -64.6, 18.8])).toBe(false); // The Virgin Islands are in the world grid.
  expect(nearUS([100, 0, 140, 60])).toBe(false);
  // Around the globe, across the 180 degree line, and all the way round.
  expect(nearUS([254.8, 39.6, 255.2, 39.9])).toBe(true);
  expect(nearUS([-465.2, 39.6, -464.8, 39.9])).toBe(true);
  expect(nearUS([178, 52, 184, 53])).toBe(true);
  expect(nearUS([178, -18, 184, -15])).toBe(false);
  expect(nearUS([-180, -60, 180, 60])).toBe(true);
});
