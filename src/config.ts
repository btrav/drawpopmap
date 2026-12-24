import type { LngLatBoundsLike } from "maplibre-gl";

/** Free OpenStreetMap-based background map, no key needed. https://openfreemap.org */
export const BASE_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";

/** The area with population data so far: Colorado, as [west, south, east, north]. */
export const DATA_BOUNDS = [-109.06, 36.99, -102.04, 41.01] as const satisfies LngLatBoundsLike;

export const DATA_URL = `${import.meta.env.BASE_URL}data/08_z12`;

/** Most tiles to load for one shape. Keeps the error under 0.03% in the Colorado trial. */
export const MAX_TILES = 100;
