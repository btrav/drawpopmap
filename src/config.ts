/** Free OpenStreetMap-based background map, no key needed. https://openfreemap.org */
export const BASE_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";

interface DataSet {
  folder: string;
  /** The area to show first, as [west, south, east, north]. */
  bounds: [number, number, number, number];
  /** Set when the data stops at these bounds, to outline them and warn about shapes past them. */
  onlyCounts?: string;
}

const COLORADO: DataSet = {
  folder: "08",
  bounds: [-109.06, 36.99, -102.04, 41.01],
  onlyCounts: "Colorado",
};
/** The 50 states and DC. Opens on the lower 48; Alaska and Hawaii count too. */
const COUNTRY: DataSet = { folder: "us", bounds: [-125, 24.4, -66.9, 49.4] };

/** `npm run dev` uses Colorado, which is quick to build. The real site uses the whole country. */
export const DATA_SET = import.meta.env.PROD ? COUNTRY : COLORADO;

/** The real site's files are on Cloudflare, because they are too big for GitHub Pages. See worker/. */
const dataUrl = (folder: string) =>
  import.meta.env.PROD
    ? `https://drawpopmap-${folder}.benjamintravis.com/`
    : `${import.meta.env.BASE_URL}data/${folder}/`;

export const DATA_URL = dataUrl(DATA_SET.folder);

/**
 * Estimates for the rest of the world. `npm run dev` leaves them out, because they take a big
 * download to build. To include them, run pipeline/world.py, then start with VITE_WORLD=1.
 */
export const WORLD_URL =
  import.meta.env.PROD || import.meta.env["VITE_WORLD"] ? dataUrl("world") : undefined;

/** Most tiles of US blocks to load for one shape. Enough for nearly any shape under 500 km wide. */
export const MAX_US_TILES = 300;

/** Most tiles of the world grid to load for one shape. They are bigger. */
export const MAX_WORLD_TILES = 100;

/** Most tiles to start loading while a line is still being drawn. Some may turn out unneeded. */
export const EARLY_TILES = 50;

/** Tiles to keep in memory, enough for a few shapes in the same place. */
export const KEPT_TILES = 600;
