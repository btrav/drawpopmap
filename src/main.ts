import type { Feature } from "geojson";
import { Map, NavigationControl, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { BASE_STYLE_URL, DATA_SET, DATA_URL, EARLY_TILES, KEPT_TILES, MAX_TILES } from "./config";
import { signedArea } from "./count/area";
import { TileCache } from "./count/cache";
import { countInside, GRID_SIZE, peopledTiles, toGrid, type Grid } from "./count/count";
import { openDataAt } from "./count/data";
import { drawOnce, LINE } from "./draw";
import { largestLoop } from "./loop";

// Without this, the production build leaves out the file that MapLibre loads tiles with.
setWorkerUrl(workerUrl);

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const drawButton = find<HTMLButtonElement>("#draw");
const clearButton = find<HTMLButtonElement>("#clear");
const result = find("#result");
const headline = find("#headline");
const detail = find("#detail");

function show(title: string, text = ""): void {
  headline.textContent = title;
  detail.textContent = text;
  result.hidden = false;
}

/** Grid units back to longitude and latitude. */
function toLngLat(x: number, y: number): [number, number] {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / GRID_SIZE)));
  return [(x / GRID_SIZE) * 360 - 180, (lat * 180) / Math.PI];
}

const pairs = (ring: number[]) =>
  Array.from({ length: ring.length / 2 }, (_, i) => toLngLat(ring[i * 2]!, ring[i * 2 + 1]!));

const { bounds, onlyCounts } = DATA_SET;
const [west, south, east, north] = bounds;

interface Data {
  grid: Grid;
  tiles: TileCache;
}
let data: Data | undefined;
let dataRequest: Promise<Data> | undefined;

function loadData(): Promise<Data> {
  dataRequest ??= openDataAt(new URL(DATA_URL, location.href))
    .then(({ grid, loadTile }) => (data = { grid, tiles: new TileCache(loadTile, KEPT_TILES) }))
    .catch((error: unknown) => {
      dataRequest = undefined; // Let the next shape try again.
      throw error;
    });
  return dataRequest;
}

/**
 * Start loading tiles as the line enters them, so most are here when the finger lifts.
 * Returns a function to call each time the line grows.
 */
function loadEarly(): (line: [number, number][]) => void {
  let started = 0;
  return (line) => {
    if (!data) return; // Without the totals, we don't know which tiles have people.
    const { grid, tiles } = data;
    const newest = line.slice(-2).flatMap(([lng, lat]) => toGrid(lng, lat));
    for (const [x, y] of peopledTiles(newest, grid)) {
      if (started >= EARLY_TILES) return;
      if (tiles.has(x, y)) continue;
      started++;
      tiles.get(x, y).catch(() => {}); // Counting asks again, and reports a failure.
    }
  };
}

function start(): void {
  const map = new Map({
    container: "map",
    style: BASE_STYLE_URL,
    bounds,
    fitBoundsOptions: { padding: 24 },
  });
  map.addControl(new NavigationControl({ showCompass: false }));

  let styleLoaded = false;
  map.on("error", ({ error }) => {
    console.error(error);
    if (!styleLoaded) show("The map couldn't load", "Check your connection and reload the page.");
  });

  const setShape = (feature?: Feature) =>
    map
      .getSource<GeoJSONSource>("shape")!
      .setData({ type: "FeatureCollection", features: feature ? [feature] : [] });
  /** Call `then` as soon as the screen shows what was last passed to setShape. */
  const onceShapeShows = (then: () => void) => {
    const check = () => {
      if (!map.isSourceLoaded("shape")) return;
      map.off("render", check);
      then();
    };
    map.on("render", check);
  };

  let latest = 0; // Goes up with every new shape, so an old count can't replace a newer one.
  let stopDrawing: (() => void) | undefined;

  const reset = () => {
    latest++;
    stopDrawing?.();
    stopDrawing = undefined;
    setShape();
    result.hidden = true;
    clearButton.hidden = true;
    drawButton.hidden = false;
    drawButton.textContent = "Draw a shape";
  };

  const count = async (line: [number, number][] | undefined) => {
    const ring = largestLoop((line ?? []).flatMap(([lng, lat]) => toGrid(lng, lat)));
    const unit = GRID_SIZE / (512 * 2 ** map.getZoom()); // Grid units per screen pixel.
    drawButton.hidden = false;
    drawButton.textContent = "Draw again";
    if (ring.length < 6 || Math.abs(signedArea(ring)) < 100 * unit ** 2) {
      setShape();
      clearButton.hidden = true;
      show("That shape was too small", "Tap Draw again, then drag around an area in one stroke.");
      return;
    }
    const outline = pairs(ring);
    setShape({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[...outline, outline[0]!]] },
    });
    clearButton.hidden = false;
    const mine = ++latest;
    show("Counting…");
    try {
      const { grid, tiles } = await loadData();
      const loadTile = (x: number, y: number) => tiles.get(x, y);
      const { population, low, high } = await countInside(ring, grid, loadTile, MAX_TILES);
      if (mine !== latest) return;
      const outside = outline.some(([x, y]) => x < west || x > east || y < south || y > north);
      const lowest = Math.floor(low + 1e-6);
      const highest = Math.ceil(high - 1e-6);
      show(
        `${Math.round(population).toLocaleString("en-US")} people`,
        `2020 Census. ` +
          (highest > lowest
            ? `Between ${lowest.toLocaleString("en-US")} and ${highest.toLocaleString("en-US")}, depending on where people live in the blocks your line cuts through.`
            : "") +
          (onlyCounts && outside ? ` Only ${onlyCounts} is counted so far.` : ""),
      );
    } catch (error) {
      if (mine !== latest) return;
      console.error(error);
      show("The count didn't finish", "Some data couldn't load. Check your connection, or try again later.");
    }
  };

  drawButton.addEventListener("click", () => {
    reset();
    drawButton.hidden = true;
    clearButton.hidden = false;
    show("Drag around an area", "Lift to finish.");
    void loadData().catch(() => {}); // Start early; a failure is reported when counting.
    const removeLine = drawOnce(map, loadEarly(), (line) => {
      stopDrawing = undefined;
      void count(line);
      onceShapeShows(removeLine); // Any sooner, and the line would flicker.
    });
    stopDrawing = removeLine;
  });
  clearButton.addEventListener("click", reset);
  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && stopDrawing) reset();
  });

  map.once("style.load", () => {
    styleLoaded = true;
    if (onlyCounts) {
      map.addSource("coverage", {
        type: "geojson",
        data: {
          type: "Feature",
          properties: {},
          geometry: {
            type: "LineString",
            coordinates: [[west, south], [east, south], [east, north], [west, north], [west, south]],
          },
        },
      });
      map.addLayer({
        id: "coverage",
        type: "line",
        source: "coverage",
        paint: { "line-color": "#666", "line-width": 1.5, "line-dasharray": [3, 3] },
      });
    }
    map.addSource("shape", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "shape-fill",
      type: "fill",
      source: "shape",
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": LINE.color, "fill-opacity": 0.15 },
    });
    map.addLayer({
      id: "shape-line",
      type: "line",
      source: "shape",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": LINE.color, "line-width": LINE.width },
    });
    drawButton.hidden = false;
  });
}

try {
  start();
} catch (error) {
  console.error(error);
  show("This browser can't show the map", "It needs WebGL, which is unavailable here.");
}
