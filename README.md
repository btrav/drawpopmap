# DrawPopMap

Draw a freehand shape or a circle on a US map and see how many people live inside it, using 2020 Census blocks.

**Status:** early. You can lasso an area in Colorado. The data for the whole country can be built, but the website doesn't use it yet. The circle tool is not built yet.

## Run it

Needs Node 22 or newer.

```sh
npm install
npm run dev
```

Counting needs Colorado's population data, which isn't in the repo. See [Prepare the data](#prepare-the-data).

`npm run check` runs the type check, tests and build, the same as the automated checks on pull requests.

## Prepare the data

The website uses Colorado (state 08) for now:

```sh
pip install -r pipeline/requirements.txt
python pipeline/download.py 08  # gets the Census block and water files
python pipeline/prepare.py 08   # builds the map data and checks it against the official counts
```

Use `us` instead of `08` for the 50 states and DC. That downloads 11 GB, needs about 15 GB of disk and 6 GB of free memory, and takes about 10 minutes to prepare on 4 cores. If a step stops, run it again and it carries on.

- `pipeline/sources.csv` lists the address, size and SHA-256 of every Census file used.
- `pipeline/official_2020.csv` has the official count for every state and county, from the separate [redistricting files](https://www2.census.gov/programs-surveys/decennial/2020/data/01-Redistricting_File--PL_94-171/). `python pipeline/download.py --official` rebuilds it.
- `python pipeline/package.py us` only redoes the last step, writing the website's files.
- The result is in `public/data/08/` or `public/data/us/`. Each has a `manifest.json` that names its other files.

To check the result:

```sh
npm run audit 08                # reads every tile and adds up its people
python pipeline/truth.py 08     # counts 300 random lassos the slow, exact way
npm run trial 08                # compares the browser counter with those
```

## Publishing

`.github/workflows/publish.yml` builds Colorado's data from the Census files and publishes the site to GitHub Pages after every change to `main`.

## Licence and credits

Code: [MIT](LICENSE). Population: US Census Bureau, 2020 Census. Background map: [OpenFreeMap](https://openfreemap.org), © OpenMapTiles, data from [OpenStreetMap](https://www.openstreetmap.org/copyright).
