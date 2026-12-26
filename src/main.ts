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
import { countAnywhere, GRID_SIZE, isWiderThanWorld, peopledTiles, ringPerWorld, toGrid, type Count, type Grid } from "./count/count";
import { openDataAt } from "./count/data";
import { Refused } from "./count/download";
import { countWorld, openWorldAt, type World } from "./count/world";
import { drawCircle, drawLine, LINE } from "./draw";
import { readLink, tidyCircle, tidyRing, writeLink, type Shape } from "./link";
import { nearUS, regionOf } from "./region";
import { describe, hasEstimate, type Result } from "./result";

// Without this, the production build leaves out the file that MapLibre loads tiles with.
setWorkerUrl(workerUrl);

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const drawButton = find<HTMLButtonElement>("#draw");
const circleButton = find<HTMLButtonElement>("#circle");
const clearButton = find<HTMLButtonElement>("#clear");
const radiusForm = find<HTMLFormElement>("#radius-form");
const radiusInput = find<HTMLInputElement>("#radius");
const unitSelect = find<HTMLSelectElement>("#unit");
const panel = find("#panel");
const result = find("#result");
const headline = find("#headline");
const comparison = find("#comparison");
const brief = find("#brief");
const note = find("#note");
const retryButton = find<HTMLButtonElement>("#retry");
const sharing = find("#sharing");
const shareButton = find<HTMLButtonElement>("#share");
const moreButton = find<HTMLButtonElement>("#more");
const shared = find("#shared");
const detail = find("#detail");
const lines = find("#lines");
const status = find("#status");

interface Message {
  title: string;
  brief?: string;
  comparison?: string | undefined;
  /** Something the person should know that isn't part of the result. */
  note?: string;
  /** What "Details" opens. */
  lines?: string[];
  action?: "share" | "retry";
}

/** Fill the box above the buttons. `quietly` leaves screen readers alone. */
function show(message: Message, quietly = false): void {
  headline.textContent = message.title;
  comparison.textContent = message.comparison ?? "";
  brief.textContent = message.brief ?? "";
  note.textContent = message.note ?? "";
  lines.replaceChildren(
    ...(message.lines ?? []).map((line) => {
      const paragraph = document.createElement("p");
      paragraph.textContent = line;
      return paragraph;
    }),
  );
  result.hidden = false;
  result.scrollTop = 0;
  sharing.hidden = message.action !== "share";
  retryButton.hidden = message.action !== "retry";
  shared.textContent = "";
  showDetails(false);
  if (!quietly) {
    const parts = [message.title, message.comparison, message.brief, message.note].filter(Boolean);
    status.textContent = parts.map((part) => part!.replace(/\.?$/, ".")).join(" ");
  }
}

function showDetails(open: boolean): void {
  detail.hidden = !open;
  moreButton.setAttribute("aria-expanded", String(open));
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

/** After the data files are replaced, a page that was already open has to look up the new ones. */
function forgetData(): void {
  data = dataRequest = worldData = worldRequest = undefined;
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

/** How often to start loading tiles while a line is drawn. Tiles asked for together share requests. */
const EARLY_PAUSE = 200;

/**
 * Start loading tiles as the line enters them, so most are here when the finger lifts.
 * Returns a function to call each time the line grows.
 */
function loadEarly(): (line: Point[]) => void {
  let started = 0;
  let used = 0; // Points of the line already dealt with.
  let last = 0;
  const load = (part: number[], grid: Grid, tiles: TileCache) => {
    for (const [x, y] of peopledTiles(part, grid)) {
      if (started >= EARLY_TILES) return;
      if (tiles.has(x, y)) continue;
      started++;
      tiles.get(x, y).catch(() => {}); // Counting asks again, and reports a failure.
    }
  };
  return (line) => {
    if (line.length < used) used = started = 0; // A new line.
    if (performance.now() - last < EARLY_PAUSE) return;
    last = performance.now();
    const there = line.slice(Math.max(0, used - 1));
    const fresh = [...there, ...there.slice(1, -1).reverse()]; // Back again, or it would be closed with a shortcut.
    used = line.length;
    // Without the totals, we don't know which tiles have people.
    for (const part of ringPerWorld(fresh.flatMap(([lng, lat]) => toGrid(lng, lat)))) {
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

/** Room to leave around a shape before the result box is there to measure. */
function firstPadding() {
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
      ? { bounds: edges(outlineOf(linked.shape)!), fitBoundsOptions: { padding: firstPadding(), maxZoom: 17 } }
      : region?.center
        ? { center: region.center, zoom: 4 }
        : { bounds, fitBoundsOptions: { padding: 24 } }),
  });
  map.addControl(new NavigationControl({ showCompass: false }));

  let styleLoaded = false;
  map.on("error", ({ error }) => {
    console.error(error);
    if (!styleLoaded) show({ title: "The map couldn't load", brief: "Check your connection and reload the page." });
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

  /** The shape on the map. It stays while the next one is drawn, in case the person cancels. */
  interface Entry {
    shape: Shape;
    outline: Point[];
    /** What was found, once it has been counted. */
    message?: Message;
    link?: string;
  }
  let entry: Entry | undefined;
  let latest = 0; // Goes up with every new shape, so an old count can't replace a newer one.
  let stopDrawing: (() => void) | undefined;
  /** Where a typed radius goes: the middle of the last circle, or of the one being drawn. */
  let circleCenter: (() => Point) | undefined;

  /** Swap the drawing buttons for Cancel, or back. */
  const setDrawing = (drawing: boolean) => {
    drawButton.hidden = circleButton.hidden = drawing;
    clearButton.hidden = false;
    clearButton.textContent = drawing ? "Cancel" : "Clear";
    panel.classList.toggle("drawing", drawing);
    panel.classList.remove("stroke");
  };

  const endDrawing = () => {
    stopDrawing?.();
    stopDrawing = undefined;
    setDrawing(false);
  };

  const reset = () => {
    latest++;
    const hadFocus = panel.contains(document.activeElement);
    endDrawing();
    entry = circleCenter = undefined;
    setShape();
    setLink("");
    status.textContent = "";
    result.hidden = radiusForm.hidden = clearButton.hidden = true;
    if (hadFocus) drawButton.focus(); // Hiding what has focus would lose a keyboard user's place.
  };

  /** Put a shape on the map, with its radius in the box if it is a circle. */
  const place = ({ shape, outline }: Entry) => {
    setShape({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[...outline, outline[0]!]] },
    });
    radiusForm.hidden = !("circle" in shape);
    if (!("circle" in shape)) return;
    const { center, radius, unit } = shape.circle;
    circleCenter = () => center;
    radiusInput.value = String(radius);
    radiusInput.setCustomValidity("");
    unitSelect.value = unit;
  };

  /** Stop drawing, and go back to the last shape if there is one. */
  const cancelDrawing = () => {
    if (!entry) return reset();
    const hadFocus = panel.contains(document.activeElement);
    endDrawing();
    if (hadFocus) drawButton.focus();
    if (!entry.message) return void count(entry);
    place(entry);
    show(entry.message);
  };

  /** Move the map if the shape is partly hidden, by the panel for example, or too small to see. */
  const bringIntoView = (outline: Point[], animate: boolean) => {
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    const box = panel.getBoundingClientRect();
    // The map can be scrolled round the globe, so look at the nearest copy of the shape.
    const [left0, , right0] = edges(outline);
    const turns = Math.round((map.getCenter().lng - (left0 + right0) / 2) / 360);
    const nearest = outline.map(([lng, lat]): Point => [lng + turns * 360, lat]);
    const [left, top, right, bottom] = edges(nearest.map((point): Point => {
      const { x, y } = map.project(point);
      return [x, y];
    }));
    const onScreen = left >= 0 && right <= width && top >= 0 && bottom <= height;
    const covered = right > box.left && left < box.right && bottom > box.top && top < box.bottom;
    if (onScreen && !covered && Math.max(right - left, bottom - top) > 40) return;
    // On a wide screen the panel is at the side. Otherwise it is at the bottom.
    const beside = width - box.right > width / 3;
    const padding = beside
      ? { top: 24, left: box.right + 24, right: 56, bottom: 48 }
      : { top: 16, left: 16, right: 16, bottom: Math.min(height - box.top + 16, height - 136) };
    map.fitBounds(edges(nearest), { padding, maxZoom: 17, animate });
  };

  const findPeople = async (outline: Point[]) => {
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
    // A US-only number doesn't change when the world's data does, so its link shouldn't either.
    const worldVersion = !usData || hasEstimate(elsewhere?.population) ? world?.version : undefined;
    return { us, world: elsewhere?.population, version: [usData?.version, worldVersion].filter(Boolean).join("-") };
  };

  /**
   * Show a finished shape and count the people in it. `linkVersion` is the version of the data
   * that a link was made with.
   */
  const count = async (next: Entry, linkVersion?: string) => {
    const { shape, outline } = next;
    entry = next;
    setDrawing(false);
    place(next);
    if (linkVersion === undefined) setLink(""); // The address may still hold the last shape.
    const mine = ++latest;
    show({ title: "Counting…" });
    try {
      const { us, world, version } = await findPeople(outline).catch((error: unknown) => {
        if (!(error instanceof Refused && error.status === 404)) throw error;
        forgetData();
        return findPeople(outline);
      });
      if (mine !== latest) return;
      const outside = outline.some(([x, y]) => x < west || x > east || y < south || y > north);
      // A number that is mostly guesswork at the edges isn't worth comparing.
      const vague = us.high - us.low > us.population / 2;
      const found: Result = describe(us, world);
      next.message = {
        ...found,
        comparison: vague ? undefined : compare(us.population + (world ?? 0), hasEstimate(world), outline),
        note:
          onlyCounts && outside
            ? `Only ${onlyCounts} is counted from the Census so far.`
            : linkVersion !== undefined && linkVersion !== version
              ? "The population data has changed since this link was made, so the number may have too."
              : "",
        action: "share",
      };
      next.link = writeLink(shape, version);
      show(next.message);
      setLink(next.link);
    } catch (error) {
      if (mine !== latest) return;
      console.error(error);
      show({
        title: "The count didn't finish",
        brief: "Check your connection and try again. If it keeps happening, this free site may have reached its daily limit, which resets at midnight UTC.",
        action: "retry",
      });
    }
    bringIntoView(outline, linkVersion === undefined);
  };

  /** Count a drawn line. Returns whether it made a shape. */
  const countLine = (line: Point[]): boolean => {
    const refuse = (title: string, brief: string) => {
      panel.classList.remove("stroke");
      show({ title, brief });
      return false;
    };
    const pixel = GRID_SIZE / (512 * 2 ** map.getZoom()); // One screen pixel in grid units.
    const ring = tidyRing(line.flatMap(([lng, lat]) => toGrid(lng, lat)), pixel);
    if (ring.length < 6 || Math.abs(signedArea(ring)) < 100 * pixel ** 2) {
      return refuse("That shape was too small", "Drag around an area in one stroke. Two fingers move the map.");
    }
    if (isWiderThanWorld(ring)) {
      return refuse("That shape is wider than the world", "Zoom in, so the map shows each place only once.");
    }
    void count({ shape: { ring }, outline: pairs(ring) });
    return true;
  };

  const countCircle = (wanted: Circle, linkVersion?: string): boolean => {
    const circle = tidyCircle(wanted);
    const outline = circleOutline(circle);
    if (!outline) {
      // Say it at the box, and leave the last result alone.
      radiusInput.setCustomValidity("That circle would reach the North or South Pole. Try a smaller radius.");
      radiusInput.reportValidity();
      return false;
    }
    void count({ shape: { circle }, outline }, linkVersion);
    return true;
  };

  /** Show the shape in the address, if it has one. */
  const openLink = (link: ReturnType<typeof readLink>) => {
    if (!link) {
      const damaged = location.hash.length > 1;
      reset();
      if (damaged) {
        show({ title: "That link didn't work", brief: "It may have been cut short. Ask for it again, or draw your own shape." });
      }
      return;
    }
    if ("ring" in link.shape) {
      void count({ shape: link.shape, outline: pairs(link.shape.ring) }, link.version);
    } else {
      countCircle(link.shape.circle, link.version);
    }
  };

  const startDrawing = (title: string, brief: string) => {
    latest++; // Cancel brings back a count that this interrupts.
    stopDrawing?.();
    setDrawing(true);
    show({ title, brief });
    // Start early; a failure is reported when counting.
    const view = map.getBounds();
    if (!WORLD_URL || nearUS([view.getWest(), view.getSouth(), view.getEast(), view.getNorth()])) {
      void loadData().catch(() => {});
    }
    void loadWorld()?.catch(() => {});
  };

  drawButton.addEventListener("click", () => {
    const prompt = ["Drag around an area", "Lift to finish. Two fingers move the map."] as const;
    startDrawing(...prompt);
    radiusForm.hidden = true;
    const load = loadEarly();
    const removeLine = drawLine(map, {
      change(line) {
        panel.classList.add("stroke"); // The prompt would be in the way.
        load(line);
      },
      cancel() {
        panel.classList.remove("stroke");
        show({ title: prompt[0], brief: prompt[1] }, true);
      },
      done(line) {
        if (!countLine(line)) return false;
        stopDrawing = undefined;
        onceShapeShows(removeLine); // Any sooner, and the line would flicker.
        return true;
      },
    });
    stopDrawing = removeLine;
  });

  circleButton.addEventListener("click", (event) => {
    startDrawing("Drag out from the center", "Or type a radius to use the cross. Tap the map to move it.");
    radiusForm.hidden = false;
    radiusInput.setCustomValidity("");
    const { center, remove } = drawCircle(map, unit, {
      change({ radius, unit }) {
        radiusInput.value = String(radius);
        show({ title: `${radius.toLocaleString("en-US")} ${unit}`, brief: "Lift to count." }, true);
      },
      tap: () => show({ title: "Set the radius", brief: "Type it below, or drag out from the center." }),
      done(circle) {
        if (!countCircle(circle)) return;
        stopDrawing = undefined;
        onceShapeShows(remove);
      },
    });
    stopDrawing = remove;
    circleCenter = center;
    if (event.detail === 0) radiusInput.select(); // Pressed by keyboard, so carry on from there.
  });

  // The browser won't submit the form while there is a complaint about its radius.
  const forgive = () => radiusInput.setCustomValidity("");
  radiusInput.addEventListener("input", forgive);
  unitSelect.addEventListener("change", forgive);
  radiusForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!circleCenter) return;
    const drawing = stopDrawing;
    if (!countCircle({ center: circleCenter(), radius: radiusInput.valueAsNumber, unit: unit() })) return;
    drawing?.();
    stopDrawing = undefined;
  });

  retryButton.addEventListener("click", () => {
    drawButton.focus(); // The button is about to go.
    if (entry) void count(entry);
  });
  moreButton.addEventListener("click", () => showDetails(!!detail.hidden));

  shareButton.addEventListener("click", async () => {
    if (!entry?.message) return;
    const url = location.href;
    const { title, comparison } = entry.message;
    const live = title === "1 person" ? "lives" : "live";
    const text = [/ (person|people)$/.test(title) ? `${title} ${live} in this area.` : `${title}.`, comparison];
    // Phones have a good share menu. On computers, copying is quicker.
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share({ title: "DrawPopMap", text: text.filter(Boolean).join(" "), url });
        return;
      } catch (error) {
        if ((error as Error).name === "AbortError") return; // They closed the menu.
      }
    }
    const copied = await navigator.clipboard.writeText(url).then(() => true, () => false);
    status.textContent = shared.textContent = copied ? "Link copied" : "Copy the link from the address bar";
  });

  // A link opened in a tab that already has the map. Changes made by setLink don't come here.
  addEventListener("hashchange", () => {
    if (!styleLoaded) return;
    const { hash } = location;
    const link = readLink(hash);
    reset();
    setLink(hash);
    if (link) map.jumpTo(map.cameraForBounds(edges(outlineOf(link.shape)!), { padding: firstPadding(), maxZoom: 17 })!);
    openLink(link);
  });

  clearButton.addEventListener("click", () => (stopDrawing ? cancelDrawing() : reset()));
  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && stopDrawing) cancelDrawing();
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
  show({ title: "This browser can't show the map", brief: "It needs WebGL, which is unavailable here." });
}
