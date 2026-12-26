import type { Feature } from "geojson";
import { Map, NavigationControl, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { circleOutline, type Circle, type Point, type Unit } from "./circle";
import { BASE_STYLE_URL, DATA_SET, DATA_URL, EARLY_TILES, KEPT_TILES, MAX_TILES, WORLD_URL } from "./config";
import { compare } from "./compare";
import { signedArea } from "./count/area";
import { TileCache } from "./count/cache";
import { countAnywhere, GRID_SIZE, peopledTiles, ringPerWorld, toGrid, type Count, type Grid } from "./count/count";
import { openDataAt } from "./count/data";
import { countWorld, openWorldAt, type World } from "./count/world";
import { drawCircle, drawOnce, LINE } from "./draw";
import { readLink, tidyCircle, tidyRing, writeLink, type Shape } from "./link";
import { nearUS, regionOf } from "./region";
import { describe, hasEstimate } from "./result";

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
const sharing = find("#sharing");
const shareButton = find<HTMLButtonElement>("#share");
const shared = find("#shared");

function show(title: string, ...lines: string[]): void {
  headline.textContent = title;
  detail.replaceChildren(
    ...lines.filter(Boolean).map((line) => {
      const paragraph = document.createElement("p");
      paragraph.textContent = line;
      return paragraph;
    }),
  );
  result.hidden = false;
  sharing.hidden = true;
}

const WORLD_CREDIT =
  '<a href="https://registry.opendata.aws/ghs-pop/">GHS-POP</a> European Commission, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>';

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
  version: string;
  grid: Grid;
  tiles: TileCache;
}
let data: Data | undefined;
let dataRequest: Promise<Data> | undefined;

function loadData(): Promise<Data> {
  dataRequest ??= openDataAt(new URL(DATA_URL, location.href))
    .then(({ version, grid, loadTile }) => (data = { version, grid, tiles: new TileCache(loadTile, KEPT_TILES) }))
    .catch((error: unknown) => {
      dataRequest = undefined; // Let the next shape try again.
      throw error;
    });
  return dataRequest;
}

const NOBODY: Count = { population: 0, low: 0, high: 0, tilesLoaded: 0, tilesApproximated: 0 };

interface WorldData extends World {
  tiles: TileCache;
}
let worldData: WorldData | undefined;
let worldRequest: Promise<WorldData> | undefined;

/** The world grid, or nothing while it is switched off. */
function loadWorld(): Promise<WorldData> | undefined {
  if (!WORLD_URL) return undefined;
  worldRequest ??= openWorldAt(new URL(WORLD_URL, location.href))
    .then((world) => {
      const tiles = new TileCache(world.loadTile, KEPT_TILES);
      return (worldData = { ...world, tiles, loadTile: (x: number, y: number) => tiles.get(x, y) });
    })
    .catch((error: unknown) => {
      worldRequest = undefined; // Let the next shape try again.
      throw error;
    });
  return worldRequest;
}

/**
 * Start loading tiles as the line enters them, so most are here when the finger lifts.
 * Returns a function to call each time the line grows.
 */
function loadEarly(): (line: Point[]) => void {
  let started = 0;
  return (line) => {
    const load = (part: number[], grid: Grid, tiles: TileCache) => {
      for (const [x, y] of peopledTiles(part, grid)) {
        if (started >= EARLY_TILES) return;
        if (tiles.has(x, y)) continue;
        started++;
        tiles.get(x, y).catch(() => {}); // Counting asks again, and reports a failure.
      }
    };
    // Without the totals, we don't know which tiles have people.
    for (const part of ringPerWorld(line.slice(-2).flatMap(([lng, lat]) => toGrid(lng, lat)))) {
      if (data) load(part, data.grid, data.tiles);
      if (!worldData) continue;
      const { gridsFor, tiles } = worldData;
      gridsFor(part).then(
        (grids) => grids.forEach((grid) => load(part, grid, tiles)),
        () => {},
      );
    }
  };
}

/** A shape's outline, or nothing if it is a circle that would reach a pole. */
const outlineOf = (shape: Shape) => ("ring" in shape ? pairs(shape.ring) : circleOutline(shape.circle));

/** The west, south, east and north edges of an outline. */
function edges(outline: Point[]): [number, number, number, number] {
  const lngs = outline.map(([lng]) => lng);
  const lats = outline.map(([, lat]) => lat);
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
}

/** Room to leave around a shape. The buttons and result cover the bottom of a phone's screen. */
function shapePadding() {
  return innerWidth < 800 ? { top: 40, left: 40, right: 40, bottom: innerHeight * 0.5 } : 80;
}

/** Change what follows "#" in the address without adding a step to the Back button. */
const setLink = (link: string) => history.replaceState(null, "", location.pathname + location.search + link);

function start(): void {
  const linked = readLink(location.hash);
  const region = WORLD_URL ? regionOf(Intl.DateTimeFormat().resolvedOptions().timeZone) : undefined;
  if (region) unitSelect.value = region.unit;
  const map = new Map({
    container: "map",
    style: BASE_STYLE_URL,
    ...(linked
      ? { bounds: edges(outlineOf(linked.shape)!), fitBoundsOptions: { padding: shapePadding(), maxZoom: 17 } }
      : region?.center
        ? { center: region.center, zoom: 4 }
        : { bounds, fitBoundsOptions: { padding: 24 } }),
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

  let comparison: string | undefined; // For the shape on screen, once it has been counted.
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
    setLink("");
    const hadFocus = [radiusForm, sharing, clearButton].some((part) => part.contains(document.activeElement));
    result.hidden = radiusForm.hidden = true;
    setDrawing(false);
    clearButton.hidden = true;
    if (hadFocus) drawButton.focus(); // Hiding what has focus would lose a keyboard user's place.
  };

  /**
   * Show a finished shape and count the people in it. `linkVersion` is the version of the data
   * that a link was made with.
   */
  const count = async (shape: Shape, outline: Point[], linkVersion?: string) => {
    let intro = "";
    if ("circle" in shape) {
      const { radius, unit } = shape.circle;
      const units = unit === "miles" && radius === 1 ? "mile" : unit;
      intro = `Within ${radius.toLocaleString("en-US")} ${units} of the center.`;
    }
    setShape({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[...outline, outline[0]!]] },
    });
    setDrawing(false);
    if (linkVersion === undefined) setLink(""); // The address may still hold the last circle.
    const mine = ++latest;
    show("Counting…");
    try {
      // Most of the world needs nothing from the US data, so don't download it there.
      const [usData, world] = await Promise.all([
        !WORLD_URL || nearUS(edges(outline)) ? loadData() : undefined,
        loadWorld(),
      ]);
      const ring = outline.flatMap(([lng, lat]) => toGrid(lng, lat));
      const [us, elsewhere] = await Promise.all([
        usData ? countAnywhere(ring, usData.grid, (x, y) => usData.tiles.get(x, y), MAX_TILES) : NOBODY,
        world && countWorld(ring, world, MAX_TILES),
      ]);
      if (mine !== latest) return;
      const outside = outline.some(([x, y]) => x < west || x > east || y < south || y > north);
      // A US-only number doesn't change when the world's data does, so its link shouldn't either.
      const worldVersion = !usData || hasEstimate(elsewhere?.population) ? world?.version : undefined;
      const version = [usData?.version, worldVersion].filter(Boolean).join("-");
      const { title, lines } = describe(us, elsewhere?.population, intro);
      // A number that is mostly guesswork at the edges isn't worth comparing.
      const vague = us.high - us.low > us.population / 2;
      const everyone = us.population + (elsewhere?.population ?? 0);
      comparison = vague ? undefined : compare(everyone, hasEstimate(elsewhere?.population), outline);
      show(
        title,
        comparison ?? "",
        ...lines,
        onlyCounts && outside ? `Only ${onlyCounts} is counted from the Census so far.` : "",
        linkVersion !== undefined && linkVersion !== version
          ? "The population data has changed since this link was made, so the number may have too."
          : "",
      );
      setLink(writeLink(shape, version));
      shared.textContent = "";
      sharing.hidden = false;
    } catch (error) {
      if (mine !== latest) return;
      console.error(error);
      show("The count didn't finish", "Some data couldn't load. Check your connection, or try again later.");
    }
  };

  const countLine = (line: Point[] | undefined) => {
    const pixel = GRID_SIZE / (512 * 2 ** map.getZoom()); // One screen pixel in grid units.
    const ring = tidyRing((line ?? []).flatMap(([lng, lat]) => toGrid(lng, lat)), pixel);
    if (ring.length < 6 || Math.abs(signedArea(ring)) < 100 * pixel ** 2) {
      reset();
      show("That shape was too small", "Tap Draw a shape, then drag around an area in one stroke.");
      return;
    }
    void count({ ring }, pairs(ring));
  };

  /** Zoom to a circle if part of it is hidden or it is too small to see. */
  const bringIntoView = (outline: Point[]) => {
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    // The map can be scrolled round the globe, so look at the nearest copy of the circle.
    const [left0, , right0] = edges(outline);
    const turns = Math.round((map.getCenter().lng - (left0 + right0) / 2) / 360);
    const nearest = outline.map(([lng, lat]): Point => [lng + turns * 360, lat]);
    const seen = nearest.map((point) => map.project(point));
    const xs = seen.map(({ x }) => x);
    const ys = seen.map(({ y }) => y);
    const [left, right] = [Math.min(...xs), Math.max(...xs)];
    const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
    if (left >= 0 && right <= width && top >= 0 && bottom <= height && right - left > 40) return;
    map.fitBounds(edges(nearest), { padding: shapePadding() });
  };

  const countCircle = (wanted: Circle, typed: boolean, linkVersion?: string) => {
    const circle = tidyCircle(wanted);
    const outline = circleOutline(circle);
    if (!outline) {
      show("That circle is too big", "It would reach the North or South Pole. Try a smaller radius.");
      return;
    }
    circleCenter = () => circle.center;
    radiusInput.value = String(circle.radius);
    radiusForm.hidden = false;
    if (typed) bringIntoView(outline);
    void count({ circle }, outline, linkVersion);
  };

  /** Show the shape in the address, if it has one. */
  const openLink = (link: ReturnType<typeof readLink>) => {
    if (!link) {
      const damaged = location.hash.length > 1;
      reset();
      if (damaged) show("That link didn't work", "It may have been cut short. Ask for it again, or draw your own shape.");
      return;
    }
    if ("ring" in link.shape) {
      void count(link.shape, pairs(link.shape.ring), link.version);
    } else {
      unitSelect.value = link.shape.circle.unit;
      countCircle(link.shape.circle, false, link.version);
    }
  };

  const startDrawing = (title: string, text: string) => {
    reset();
    setDrawing(true);
    show(title, text);
    // Start early; a failure is reported when counting.
    const view = map.getBounds();
    if (!WORLD_URL || nearUS([view.getWest(), view.getSouth(), view.getEast(), view.getNorth()])) {
      void loadData().catch(() => {});
    }
    void loadWorld()?.catch(() => {});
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

  shareButton.addEventListener("click", async () => {
    const url = location.href;
    // Phones have a good share menu. On computers, copying is quicker.
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share({ title: "DrawPopMap", text: `${headline.textContent} live in this area.${comparison ? ` ${comparison}` : ""}`, url });
        return;
      } catch (error) {
        if ((error as Error).name === "AbortError") return; // They closed the menu.
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      shared.textContent = "Link copied";
    } catch {
      shared.textContent = "Copy the link from the address bar";
    }
  });

  // A link opened in a tab that already has the map. Changes made by setLink don't come here.
  addEventListener("hashchange", () => {
    if (!styleLoaded) return;
    const { hash } = location;
    const link = readLink(hash);
    reset();
    setLink(hash);
    if (link) map.jumpTo(map.cameraForBounds(edges(outlineOf(link.shape)!), { padding: shapePadding(), maxZoom: 17 })!);
    openLink(link);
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
      ...(WORLD_URL && { attribution: WORLD_CREDIT }),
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
    if (location.hash.length > 1) openLink(readLink(location.hash));
  });
}

try {
  start();
} catch (error) {
  console.error(error);
  show("This browser can't show the map", "It needs WebGL, which is unavailable here.");
}
