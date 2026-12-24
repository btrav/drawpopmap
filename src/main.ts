import type { Feature } from "geojson";
import { Map, NavigationControl, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { circleOutline, type Circle, type Point, type Unit } from "./circle";
import { BASE_STYLE_URL, DATA_SET, DATA_URL, EARLY_TILES, KEPT_TILES, MAX_TILES } from "./config";
import { signedArea } from "./count/area";
import { TileCache } from "./count/cache";
import { countAnywhere, GRID_SIZE, peopledTiles, toGrid, type Grid } from "./count/count";
import { openDataAt } from "./count/data";
import { drawCircle, drawOnce, LINE } from "./draw";
import { largestLoop } from "./loop";

// Without this, the production build leaves out the file that MapLibre loads tiles with.
setWorkerUrl(workerUrl);

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const drawButton = find<HTMLButtonElement>("#draw");
const circleButton = find<HTMLButtonElement>("#circle");
const clearButton = find<HTMLButtonElement>("#clear");
const radiusForm = find<HTMLFormElement>("#radius-form");
const radiusInput = find<HTMLInputElement>("#radius");
const unitSelect = find<HTMLSelectElement>("#unit");
const result = find("#result");
const headline = find("#headline");
const detail = find("#detail");

function show(title: string, text = ""): void {
  headline.textContent = title;
  detail.textContent = text;
  result.hidden = false;
}

const unit = () => unitSelect.value as Unit;

/** Grid units back to longitude and latitude. */
function toLngLat(x: number, y: number): Point {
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
function loadEarly(): (line: Point[]) => void {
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
  /** Where a typed radius goes: the middle of the last circle, or of the one being drawn. */
  let circleCenter: (() => Point) | undefined;

  /** Swap the drawing buttons for Clear, or back. */
  const setDrawing = (drawing: boolean) => {
    drawButton.hidden = circleButton.hidden = drawing;
    clearButton.hidden = false;
  };

  const reset = () => {
    latest++;
    stopDrawing?.();
    stopDrawing = circleCenter = undefined;
    setShape();
    const hadFocus = radiusForm.contains(document.activeElement) || document.activeElement === clearButton;
    result.hidden = radiusForm.hidden = true;
    setDrawing(false);
    clearButton.hidden = true;
    if (hadFocus) drawButton.focus(); // Hiding what has focus would lose a keyboard user's place.
  };

  /** Show a finished shape and count the people in it. */
  const count = async (outline: Point[], intro: string) => {
    setShape({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[...outline, outline[0]!]] },
    });
    setDrawing(false);
    const mine = ++latest;
    show("Counting…");
    try {
      const { grid, tiles } = await loadData();
      const loadTile = (x: number, y: number) => tiles.get(x, y);
      const ring = outline.flatMap(([lng, lat]) => toGrid(lng, lat));
      const { population, low, high } = await countAnywhere(ring, grid, loadTile, MAX_TILES);
      if (mine !== latest) return;
      const outside = outline.some(([x, y]) => x < west || x > east || y < south || y > north);
      const lowest = Math.floor(low + 1e-6);
      const highest = Math.ceil(high - 1e-6);
      show(
        `${Math.round(population).toLocaleString("en-US")} people`,
        `${intro}2020 Census. ` +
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

  const countLine = (line: Point[] | undefined) => {
    const ring = largestLoop((line ?? []).flatMap(([lng, lat]) => toGrid(lng, lat)));
    const pixel = GRID_SIZE / (512 * 2 ** map.getZoom()); // One screen pixel in grid units.
    if (ring.length < 6 || Math.abs(signedArea(ring)) < 100 * pixel ** 2) {
      reset();
      show("That shape was too small", "Tap Draw a shape, then drag around an area in one stroke.");
      return;
    }
    void count(pairs(ring), "");
  };

  /** Zoom to a circle if part of it is hidden or it is too small to see. */
  const bringIntoView = (outline: Point[]) => {
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    const seen = outline.map((point) => map.project(point));
    const xs = seen.map(({ x }) => x);
    const ys = seen.map(({ y }) => y);
    const [left, right] = [Math.min(...xs), Math.max(...xs)];
    const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
    if (left >= 0 && right <= width && top >= 0 && bottom <= height && right - left > 40) return;
    const corners = [map.unproject([left, bottom]), map.unproject([right, top])] as const;
    // The buttons and result cover the bottom of a phone's screen.
    const padding = width < 800 ? { top: 40, left: 40, right: 40, bottom: height * 0.5 } : 80;
    map.fitBounds([corners[0], corners[1]], { padding });
  };

  const countCircle = (circle: Circle, typed: boolean) => {
    const outline = circleOutline(circle);
    if (!outline) {
      show("That circle is too big", "It would reach the North or South Pole. Try a smaller radius.");
      return;
    }
    circleCenter = () => circle.center;
    radiusInput.value = String(circle.radius);
    radiusForm.hidden = false;
    if (typed) bringIntoView(outline);
    const units = circle.unit === "miles" && circle.radius === 1 ? "mile" : circle.unit;
    void count(outline, `Within ${circle.radius.toLocaleString("en-US")} ${units} of the center. `);
  };

  const startDrawing = (title: string, text: string) => {
    reset();
    setDrawing(true);
    show(title, text);
    void loadData().catch(() => {}); // Start early; a failure is reported when counting.
  };

  drawButton.addEventListener("click", () => {
    startDrawing("Drag around an area", "Lift to finish.");
    const removeLine = drawOnce(map, loadEarly(), (line) => {
      stopDrawing = undefined;
      countLine(line);
      onceShapeShows(removeLine); // Any sooner, and the line would flicker.
    });
    stopDrawing = removeLine;
  });

  circleButton.addEventListener("click", (event) => {
    startDrawing("Drag out from the center", "Or type a radius to use the cross. Tap the map to move it.");
    radiusForm.hidden = false;
    const { center, remove } = drawCircle(map, unit, {
      change({ radius, unit }) {
        radiusInput.value = String(radius);
        show(`${radius.toLocaleString("en-US")} ${unit}`, "Lift to count.");
      },
      tap: () => show("Set the radius", "Type it below, or drag out from the center."),
      done(circle) {
        stopDrawing = undefined;
        countCircle(circle, false);
        onceShapeShows(remove);
      },
    });
    stopDrawing = remove;
    circleCenter = center;
    if (event.detail === 0) radiusInput.select(); // Pressed by keyboard, so carry on from there.
  });

  radiusForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!circleCenter) return;
    const circle: Circle = { center: circleCenter(), radius: radiusInput.valueAsNumber, unit: unit() };
    if (circleOutline(circle)) {
      stopDrawing?.();
      stopDrawing = undefined;
    }
    countCircle(circle, true);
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
    map.addSource("shape", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      tolerance: 0, // Don't simplify, or circles get corners.
    });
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
    drawButton.hidden = circleButton.hidden = false;
  });
}

try {
  start();
} catch (error) {
  console.error(error);
  show("This browser can't show the map", "It needs WebGL, which is unavailable here.");
}
