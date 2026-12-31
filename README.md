# DrawPopMap

Draw a freehand shape, a circle or a rectangle anywhere on a world map and see how many people live inside it. In the US it counts 2020 Census blocks. Elsewhere it shows an estimate. [How we count](https://benjamintravis.com/drawpopmap/how-we-count.html) explains how far to trust each.

**Status:** early. It covers the whole world. You can move or copy a shape somewhere else at its true size, compare up to four areas, and Share sends a link that shows the same shapes and numbers.

## Run it

Needs Node 22 or newer.

```sh
npm install
npm run dev
```

This uses the live site's population data, so you don't need to build any.

`npm run check` runs the type check, tests and build, the same as the automated checks on pull requests. The tests count real shapes in Washington, DC, from the files in `src/count/sample/`.

[CONTRIBUTING.md](CONTRIBUTING.md) says where things are and how to send a change.

## Prepare the data

You only need this to change the data. Colorado (state 08) is quick to build:

```sh
pip install -r pipeline/requirements.txt
python pipeline/download.py 08  # gets the Census block and water files
python pipeline/prepare.py 08   # builds the map data and checks it against the official counts
VITE_DATA=08 npm run dev        # shows it on the map
```

Use `us` instead of `08` for the 50 states, DC and Puerto Rico. That downloads 11 GB, needs about 15 GB of disk and 6 GB of free memory, and takes about 10 minutes to prepare on 4 cores. If a step stops, run it again and it carries on.

- `pipeline/sources.csv` lists the address, size and SHA-256 of every Census file used.
- `pipeline/official_2020.csv` has the official count for every state and county, from the separate [redistricting files](https://www2.census.gov/programs-surveys/decennial/2020/data/01-Redistricting_File--PL_94-171/). `python pipeline/download.py --official` rebuilds it.
- For the July 2025 estimate, run `python pipeline/download.py --official --estimates`, `python pipeline/estimate.py` and then `package.py`. Without it, the site just leaves that line out.
- `python pipeline/package.py us` only redoes the last step, writing the website's files.
- The result is in `public/data/08/` or `public/data/us/`. Each has a `manifest.json` that names its other files.

To check the result:

```sh
npm run audit 08                # reads every tile and adds up its people
python pipeline/truth.py 08     # counts 300 random lassos the slow, exact way
npm run trial 08                # compares the browser counter with those
```

### The rest of the world

`python pipeline/world.py` downloads the [GHS-POP](https://registry.opendata.aws/ghs-pop/) world population grid for 2020 (6 GB) and packs it into `public/data/world/` in about 5 minutes. It leaves out the 50 states, DC and Puerto Rico, along the Census Bureau's own outline, so shapes across the border count each side once. It checks that every other country keeps its total. `npm run audit:world` then reads every tile back.

`python pipeline/borders.py` counts the people of that grid in each country and region (about 10 minutes, and 2 GB to download the first time), and `python pipeline/pick.py` writes `public/places/`, the borders and counts behind tapping a state, region or country, and adds the regions to the place search. Which regions a country has, and their names, are in `pipeline/regions.py`. Those files are small and in the repo. Run both again after either data set changes, or shared links will say that the data changed.

`python pipeline/backup_map.py` writes `public/backup-map.bin`, a simple map from Natural Earth. The page only downloads it if OpenFreeMap doesn't answer, and then draws the map with it. To see it, block `tiles.openfreemap.org` in the browser's developer tools.

 After either data set changes, `npm run examples` counts the first screen's examples again. To see the result on the map, start the site with `VITE_DATA=all npm run dev`.

These are estimates, made by spreading census totals over buildings seen by satellite. They are much less exact than US block counts, above all for small areas.

## Publishing

`.github/workflows/publish.yml` publishes the site to GitHub Pages after every change to `main`. To undo a bad change, revert it on `main`.

The data is too big for GitHub Pages, so Cloudflare Workers serve it as plain files: `drawpopmap-us` and `drawpopmap-world`, each at that name on `benjamintravis.com`. They run no code, so [requests are free and unlimited](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), even on the Workers Free plan. That plan allows 20,000 files in each, which is why the pipeline packs neighboring tiles together. To publish new data, use the settings in [`worker/`](worker/):

```sh
npx wrangler deploy --config worker/us.jsonc
npx wrangler deploy --config worker/world.jsonc
node worker/files.ts && npx wrangler deploy --config worker/files.jsonc
```

A third, `drawpopmap-files`, has the borders, the place search and the backup map, to spare the monthly traffic limit of GitHub Pages. Publish it after any of those change. If you forget, or if it is down, the page uses the copies that come with it.

To undo that, choose an earlier version under Deployments in the Worker's Cloudflare page. If the format of the files changed too, put back the site and the data together.

## Once a year

The Census Bureau publishes new estimates for July of the year before, usually in May for cities. To move from 2025 to 2026:

1. Change `2025` to `2026` in `ESTIMATES` in `pipeline/download.py` and in the file names there and in `pipeline/estimate.py`. Check that the columns still have the same names.
2. Run `download.py --official --estimates` and then `estimate.py`. It stops if fewer than 98% of cities with unchanged borders are within 0.5% of their own estimate. Compare the national total it prints with the Census Bureau's. It should be the 50 states and DC plus Puerto Rico.
3. Run `package.py us`, then `npm run audit us`, which adds up every tile for both years. Run `python pipeline/pick.py` for the states.
4. Run `python pipeline/sample.py` and `npm run examples`, and change "July 2025" in `src/result.ts`, its test, `src/count/accuracy.test.ts` and `how-we-count.html`.
5. Run `npm run check`, look at a few shapes with `VITE_DATA=all npm run dev`, then publish the data and the site together.

The 2020 counts stay until the 2030 Census. If the Census Bureau or the European Commission replaces a file, the download stops, because the file no longer matches `pipeline/sources.csv`.

## Licence and credits

Code: [MIT](LICENSE). Population: US Census Bureau, 2020 Census. World grid: GHS-POP R2023A, European Commission, Joint Research Centre, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), repacked. Place search: [GeoNames](https://www.geonames.org), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), rebuilt with `pipeline/search.mjs`. Borders of countries and regions: [Natural Earth](https://www.naturalearthdata.com), public domain, with people put in regions by [geoBoundaries](https://www.geoboundaries.org), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Background map: [OpenFreeMap](https://openfreemap.org), © OpenMapTiles, data from [OpenStreetMap](https://www.openstreetmap.org/copyright).
