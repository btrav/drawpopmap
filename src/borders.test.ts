import type { StyleSpecification } from "maplibre-gl";
import { expect, test } from "vitest";
import { showRegions } from "./borders";

const line = (id: string, minzoom?: number) => ({
  id,
  type: "line",
  source: "openmaptiles",
  "source-layer": "boundary",
  ...(minzoom && { minzoom }),
  paint: { "line-color": "#b3b3b3" },
});
const style = (layers: object[]) => ({ version: 8, sources: {}, layers }) as StyleSpecification;

test("regions get borders from far away, up to where the map style draws them itself", () => {
  const { layers } = showRegions(style([line("boundary_3", 8), line("boundary_2")]));
  expect(layers.map(({ id }) => id)).toEqual(["region-borders", "boundary_3", "boundary_2"]);
  expect(layers[0]).toMatchObject({ minzoom: 2, maxzoom: 8, source: "openmaptiles" });
});

test("a map style without those layers stays as it is", () => {
  const other = style([line("roads")]);
  expect(showRegions(other)).toEqual(other);
});
