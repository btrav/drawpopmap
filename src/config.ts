/** Free OpenStreetMap-based background map, no key needed. https://openfreemap.org */
export const BASE_STYLE_URL = "https://tiles.openfreemap.org/styles/positron";

/** Set in vite.config.ts. */
declare const FILES_VERSION: string;

/**
 * Where the borders, the place search and the backup map are. They come with the page too, but traffic
 * from Cloudflare is free and GitHub Pages has a monthly limit. See worker/files.ts.
 */
export const FILE_URLS = [
  ...(import.meta.env.PROD ? [`https://drawpopmap-files.benjamintravis.com/${FILES_VERSION}/`] : []),
  import.meta.env.BASE_URL,
];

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
/** The 50 states, DC and Puerto Rico. Opens on the lower 48. */
const COUNTRY: DataSet = { folder: "us", bounds: [-125, 24.4, -66.9, 49.4] };

/**
 * `npm run dev` reads the live site's data, so there is nothing to build first. To see your own,
 * set VITE_DATA to 08 for Colorado, or to all for the US and the rest of the world.
 */
const own: string | undefined = import.meta.env.PROD ? undefined : import.meta.env["VITE_DATA"];
export const DATA_SET = own === "08" ? COLORADO : COUNTRY;

/** The real site's files are on Cloudflare, because they are too big for GitHub Pages. See worker/. */
const dataUrl = (folder: string) =>
  own ? `${import.meta.env.BASE_URL}data/${folder}/` : `https://drawpopmap-${folder}.benjamintravis.com/`;

export const DATA_URL = dataUrl(DATA_SET.folder);

/** Estimates for the rest of the world. */
export const WORLD_URL = own === "08" ? undefined : dataUrl("world");

/** Most tiles of US blocks to load for one shape. Enough for nearly any shape under 500 km wide. */
export const MAX_US_TILES = 300;

/** Most tiles of the world grid to load for one shape. They are bigger. */
export const MAX_WORLD_TILES = 100;

/** Most tiles to start loading while a line is still being drawn. Some may turn out unneeded. */
export const EARLY_TILES = 50;

/** Tiles to keep in memory, enough for a few shapes in the same place. */
export const KEPT_TILES = 600;
