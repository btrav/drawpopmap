import type { LngLatBoundsLike } from "maplibre-gl";

/** Free OpenStreetMap-based background map, no key needed. https://openfreemap.org */
export const BASE_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";

/** Opening view: the lower 48 states, as [west, south, east, north]. */
export const OPENING_BOUNDS = [-125, 24.4, -66.9, 49.4] as const satisfies LngLatBoundsLike;
