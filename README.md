# DrawPopMap

Draw a freehand shape or a circle on a US map and see how many people live inside it, using 2020 Census blocks.

**Status:** early. The map loads; drawing (freehand and circle) and counting are not built yet.

## Run it

Needs Node 22 or newer.

```sh
npm install
npm run dev
```

`npm run check` runs the type check, tests and build, the same as the automated checks on pull requests.

## Prepare the data

Only needed to rebuild the population data. Colorado (state 08) is the test state. Put its 2020 [block file](https://www2.census.gov/geo/tiger/TIGER2020/TABBLOCK20/) in `data/raw/blocks_08/` and its county [water files](https://www2.census.gov/geo/tiger/TIGER2020/AREAWATER/) in `data/raw/water_08/`, still zipped. Then:

```sh
pip install -r pipeline/requirements.txt
python pipeline/prepare.py 08   # builds the map data and checks it against the official count
python pipeline/truth.py 08     # counts 300 random lassos the slow, exact way
npm run trial 08 12             # compares the browser counter with those
```

## Licence and credits

Code: [MIT](LICENSE). Population: US Census Bureau, 2020 Census. Background map: [OpenFreeMap](https://openfreemap.org), © OpenMapTiles, data from [OpenStreetMap](https://www.openstreetmap.org/copyright).
