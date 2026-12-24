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
/** The whole country. Not in use yet: swap it in below once its files are ready. */
export const COUNTRY: DataSet = { folder: "us", bounds: [-125, 24.4, -66.9, 49.4] };

export const DATA_SET = COLORADO;

/** Where the data folders are. Can be another site, such as "https://data.example.com/". */
const DATA_BASE_URL = `${import.meta.env.BASE_URL}data/`;

export const DATA_URL = `${DATA_BASE_URL}${DATA_SET.folder}/`;

/** Most tiles to load for one shape. Keeps the error under 0.03% in the Colorado trial. */
export const MAX_TILES = 100;

/** Most tiles to start loading while a line is still being drawn. Some may turn out unneeded. */
export const EARLY_TILES = 50;

/** Tiles to keep in memory, enough for a few shapes in the same place. */
export const KEPT_TILES = 300;
