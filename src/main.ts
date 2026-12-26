import type { Feature } from "geojson";
import { Map, NavigationControl, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { COLORS, overlapNote, sideBySide } from "./areas";
import { circleOutline, type Circle, type Point, type Unit } from "./circle";
import { BASE_STYLE_URL, DATA_SET, DATA_URL, EARLY_TILES, KEPT_TILES, MAX_TILES, WORLD_URL } from "./config";
import { compare } from "./compare";
import { signedArea } from "./count/area";
import { TileCache } from "./count/cache";
import { countAnywhere, GRID_SIZE, isWiderThanWorld, peopledTiles, ringPerWorld, toGrid, toOutline, type Count, type Grid } from "./count/count";
import { openDataAt } from "./count/data";
import { COUNTED, EXAMPLES, type Example } from "./examples";
import { Refused } from "./count/download";
import { countWorld, openWorldAt, type World } from "./count/world";
import { drawCircle, drawLine, drawMoving, LINE_WIDTH } from "./draw";
import { createHandle } from "./handle";
import { MAX_SHAPES, readLink, tidyCircle, tidyName, tidyRing, writeLink, type Shape } from "./link";
import { addPoints, moveOutline } from "./move";
import { nearUS, regionOf } from "./region";
import { describe, hasEstimate, type Counts, type Result } from "./result";

// Without this, the production build leaves out the file that MapLibre loads tiles with.
setWorkerUrl(workerUrl);

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const drawButton = find<HTMLButtonElement>("#draw");
const circleButton = find<HTMLButtonElement>("#circle");
const switchButton = find<HTMLButtonElement>("#switch");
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
const areaList = find("#areas");
const exampleBox = find("#examples");
const exampleList = find("#example-list");
const nameForm = find<HTMLFormElement>("#name-form");
const nameInput = find<HTMLInputElement>("#name");
const actions = find("#actions");
const shareButton = find<HTMLButtonElement>("#share");
const compareButton = find<HTMLButtonElement>("#compare");
const renameButton = find<HTMLButtonElement>("#rename");
const removeButton = find<HTMLButtonElement>("#remove");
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
  buttons?: HTMLElement[];
}

const INTRO: Message = {
  title: "How many people live there?",
  brief: "Draw around any place on Earth to find out.",
};

/** Fill the box above the buttons. Screen readers say all of it, or `spoken` if that is given. */
function show(message: Message, spoken?: string): void {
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
  for (const button of actions.querySelectorAll("button")) button.hidden = !message.buttons?.includes(button);
  actions.hidden = !message.buttons?.length;
  shared.textContent = "";
  showDetails(false);
  const { title, comparison: compared, brief: source, note: extra } = message;
  if (spoken !== "") status.textContent = spoken ?? sentences(title, compared, source, extra);
}

/** Join parts into one text, with a full stop after each. */
const sentences = (...parts: (string | undefined)[]) =>
  parts.filter(Boolean).map((part) => part!.replace(/\.?$/, ".")).join(" ");

function showDetails(open: boolean): void {
  detail.hidden = !open;
  moreButton.setAttribute("aria-expanded", String(open));
}

const WORLD_CREDIT =
  '<a href="https://registry.opendata.aws/ghs-pop/">GHS-POP</a> European Commission, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>';

const unit = () => unitSelect.value as Unit;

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
const outlineOf = (shape: Shape) => ("ring" in shape ? toOutline(shape.ring) : circleOutline(shape.circle));

/** The west, south, east and north edges of an outline. */
function edges(outline: Point[]): [number, number, number, number] {
  const lngs = outline.map(([lng]) => lng);
  const lats = outline.map(([, lat]) => lat);
  return [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)];
}

/** The balance point of an outline, for its name. */
function middle(outline: Point[]): Point {
  const [x0, y0] = outline[0]!; // Measure from here, because small areas far from zero lose digits.
  let [area, x, y] = [0, 0, 0];
  outline.forEach(([ax, ay], i) => {
    const [bx, by] = outline[(i + 1) % outline.length]!;
    const part = (ax - x0) * (by - y0) - (bx - x0) * (ay - y0);
    area += part;
    x += (ax + bx - 2 * x0) * part;
    y += (ay + by - 2 * y0) * part;
  });
  return area ? [x0 + x / area / 3, y0 + y / area / 3] : [x0, y0];
}

/** Room to leave around a shape before the result box is there to measure. */
function firstPadding() {
  return innerWidth < 800 ? { top: 40, left: 40, right: 40, bottom: innerHeight * 0.5 } : 80;
}

/** Change what follows "#" in the address without adding a step to the Back button. */
const setLink = (link: string) => history.replaceState(null, "", location.pathname + location.search + link);

function start(): void {
  const linked = readLink(location.hash);
  if (linked) show({ title: "Counting…" }, ""); // The page starts out with the introduction.
  const region = WORLD_URL ? regionOf(Intl.DateTimeFormat().resolvedOptions().timeZone) : undefined;
  if (region) unitSelect.value = region.unit;
  const map = new Map({
    container: "map",
    style: BASE_STYLE_URL,
    ...(linked
      ? { bounds: edges(linked.shapes.flatMap((shape) => outlineOf(shape)!)), fitBoundsOptions: { padding: firstPadding(), maxZoom: 17 } }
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

  /** Call `then` as soon as the screen shows what `drawAreas` last put on the map. */
  const onceShapeShows = (then: () => void) => {
    const check = () => {
      if (!map.isSourceLoaded("shape")) return;
      map.off("render", check);
      then();
    };
    map.on("render", check);
  };

  /** A shape on the map. The old ones stay while a new one is drawn, in case the person cancels. */
  interface Entry {
    shape: Shape;
    outline: Point[];
    /** Which of the colors it has, and its number until it is given a name. */
    slot: number;
    /** Where it was before any moves, so that moving it often doesn't wear it down. */
    origin?: { outline: Point[]; middle: Point } | undefined;
    /** The spot its handle holds. */
    middle: Point;
    name?: string | undefined;
    /** What was found, once it has been counted. */
    found?: Result & {
      comparison: string | undefined;
      people: number;
      isEstimate: boolean;
      versions: Counts["versions"];
    };
    failed?: boolean;
  }
  let entries: Entry[] = [];
  let chosen: Entry | undefined; // The area picked from the list when there are several.
  let linkVersion: string | undefined; // The data that the open link was made with.
  let adding = false; // Whether the shape being drawn joins the others or takes their place.
  let drawing: "line" | "circle" | "move" | undefined;
  let held: Entry | undefined; // The area being moved, which is off the map until it is dropped.
  let stopDrawing: (() => void) | undefined;
  /** Where the circle being drawn has its middle. */
  let circleCenter: (() => Point) | undefined;

  const nameOf = ({ name, slot }: Entry) => name ?? `Area ${slot + 1}`;
  /** The first color that no area has. */
  const freeSlot = () => COLORS.findIndex((_, slot) => !entries.some((entry) => entry.slot === slot));

  /** Put the areas on the map, with their names if there are several. */
  const drawAreas = () => {
    const features = entries.filter((entry) => entry !== held).flatMap((entry): Feature[] => {
      const properties = { color: COLORS[entry.slot]!, name: nameOf(entry), chosen: entry === chosen };
      const { outline } = entry;
      const area: Feature = {
        type: "Feature",
        properties,
        geometry: { type: "Polygon", coordinates: [[...outline, outline[0]!]] },
      };
      const label: Feature = {
        type: "Feature",
        properties,
        geometry: { type: "Point", coordinates: entry.middle },
      };
      return entries.length > 1 ? [area, label] : [area];
    });
    map.getSource<GeoJSONSource>("shape")!.setData({ type: "FeatureCollection", features });
  };

  /** List the areas with their numbers. */
  const listAreas = () => {
    const most = Math.max(1, ...entries.map(({ found }) => found?.people ?? 0));
    const part = (className: string, text = "") => {
      const span = document.createElement("span");
      span.className = className;
      span.textContent = text;
      return span;
    };
    // The buttons are made afresh, which would lose a keyboard user's place.
    const focused = [...areaList.children].findIndex((item) => item.contains(document.activeElement));
    areaList.replaceChildren(
      ...entries.map((entry) => {
        const { found, failed, slot } = entry;
        const button = document.createElement("button");
        button.type = "button";
        button.style.setProperty("--color", COLORS[slot]!);
        button.style.setProperty("--share", `${((found?.people ?? 0) / most) * 100}%`);
        button.setAttribute("aria-pressed", String(entry === chosen));
        const number = found?.title.replace(/ (people|person|here)$/, "");
        button.append(
          part("swatch"),
          part("name", nameOf(entry)),
          part("number", number ?? (failed ? "Didn't finish" : "Counting…")),
          part("bar"),
        );
        button.addEventListener("click", () => {
          chosen = entry === chosen ? undefined : entry;
          nameForm.hidden = true;
          render("");
          drawAreas(); // Its name makes way for the handle.
          if (chosen) bringIntoView([entry.outline], true);
        });
        const item = document.createElement("li");
        item.append(button);
        return item;
      }),
    );
    if (focused >= 0) areaList.children[focused]?.querySelector("button")!.focus();
  };

  /** Show what is known about the areas, unless one is being drawn. */
  const render = (spoken?: string) => {
    if (drawing) return;
    const several = entries.length > 1;
    if (!several) [chosen] = entries;
    const isCounted = entries.every(({ found }) => found);
    const version = [0, 1].map((i) => entries.map(({ found }) => found?.versions[i]).find(Boolean));
    const versionText = version.filter(Boolean).join("-");
    const link = writeLink(entries.map(({ shape }) => shape), versionText, several ? entries.map(({ name }) => name) : []);
    if (entries.length && isCounted) setLink(link);

    panel.classList.remove("drawing", "stroke");
    if (chosen) handle.show({ ...chosen, color: COLORS[chosen.slot]!, name: several ? nameOf(chosen) : "this area" });
    else handle.hide();
    result.classList.toggle("several", several);
    exampleBox.hidden = entries.length > 0;
    drawButton.hidden = circleButton.hidden = several;
    switchButton.hidden = true;
    clearButton.hidden = !entries.length;
    clearButton.textContent = several ? "Clear all" : "Clear";
    compareButton.textContent = several ? "Add another" : "Compare";
    areaList.hidden = !several;
    if (!several) nameForm.hidden = true;
    radiusForm.hidden = !(chosen && "circle" in chosen.shape);
    if (chosen && "circle" in chosen.shape) {
      const { radius, unit } = chosen.shape.circle;
      radiusInput.value = String(radius);
      radiusInput.setCustomValidity("");
      unitSelect.value = unit;
    }
    if (!entries.length) return show(INTRO, spoken);

    const outside = entries.some(({ outline }) =>
      outline.some(([x, y]) => x < west || x > east || y < south || y > north),
    );
    const notes = [
      isCounted && linkVersion !== undefined && linkVersion !== versionText
        ? "The population data has changed since this link was made, so the numbers may have too."
        : "",
      isCounted && onlyCounts && outside ? `Only ${onlyCounts} is counted from the Census so far.` : "",
    ];
    const hasFailed = entries.some(({ failed }) => failed);
    const failure = "Check your connection and try again.";
    if (!several) {
      const { found } = chosen!;
      if (hasFailed) show({ title: "The count didn't finish", brief: failure, buttons: [retryButton] }, spoken);
      else if (!found) show({ title: "Counting…" }, spoken);
      else show({ ...found, note: sentences(...notes), buttons: [shareButton, compareButton, moreButton] }, spoken);
      return;
    }
    listAreas();
    const areas = entries.map((entry) => ({
      name: nameOf(entry),
      people: entry.found?.people ?? 0,
      isEstimate: !!entry.found?.isEstimate,
      ring: entry.outline.flatMap(([lng, lat]) => toGrid(lng, lat)),
    }));
    show(
      {
        title: (isCounted && sideBySide(areas)) || "",
        comparison: chosen?.found?.comparison,
        lines: [
          ...(chosen?.found?.lines ?? []),
          ...(overlapNote(areas) ? ["People where areas overlap are counted in each of them."] : []),
        ],
        note: sentences(overlapNote(areas), ...notes, hasFailed ? failure : ""),
        buttons: [
          ...(hasFailed ? [retryButton] : []),
          ...(isCounted && !chosen ? [shareButton] : []),
          ...(entries.length < MAX_SHAPES && !chosen ? [compareButton] : []),
          ...(chosen ? [renameButton, removeButton] : []),
          ...(chosen?.found ? [moreButton] : []),
        ],
      },
      spoken,
    );
  };

  const endDrawing = () => {
    stopDrawing?.();
    stopDrawing = drawing = circleCenter = held = undefined;
    adding = false;
    handle.release();
    panel.classList.remove("moving");
  };

  const reset = () => {
    const hadFocus = panel.contains(document.activeElement);
    endDrawing();
    entries = [];
    linkVersion = undefined;
    drawAreas();
    setLink("");
    status.textContent = "";
    render("");
    if (hadFocus) drawButton.focus(); // Hiding what has focus would lose a keyboard user's place.
  };

  /** Stop drawing, and go back to the areas that were there. */
  const cancelDrawing = () => {
    const hadFocus = panel.contains(document.activeElement);
    if (held) stopMoving(drawAreas);
    endDrawing();
    status.textContent = "";
    render(entries.length ? undefined : "");
    if (hadFocus) (entries.length > 1 ? compareButton : drawButton).focus();
  };

  /** Move the map if shapes are partly hidden, by the panel for example, or too small to see. */
  const bringIntoView = (outlines: Point[][], animate: boolean) => {
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    const box = panel.getBoundingClientRect();
    // The map can be scrolled round the globe, so look at the nearest copy of each shape.
    let near = map.getCenter().lng;
    const copies = outlines.map((outline) => {
      const [left, , right] = edges(outline);
      const turns = Math.round((near - (left + right) / 2) / 360);
      near = (left + right) / 2 + turns * 360;
      return outline.map(([lng, lat]): Point => [lng + turns * 360, lat]);
    });
    const onScreen = (points: Point[]) =>
      edges(points.map((point): Point => {
        const { x, y } = map.project(point);
        return [x, y];
      }));
    const [left, top, right, bottom] = onScreen(copies.flat());
    const size = Math.max(right - left, bottom - top);
    const isInside = left >= 0 && right <= width && top >= 0 && bottom <= height;
    const covered = right > box.left && left < box.right && bottom > box.top && top < box.bottom;
    if (isInside && !covered && size > 40) return;
    const side = outlines.length > 1 ? 40 : 16; // Names can stick out of small areas.
    // On a wide screen the panel is at the side. Otherwise it is at the bottom.
    const beside = width - box.right > width / 3;
    const padding = beside
      ? { top: 24, left: box.right + 24, right: 56, bottom: 48 }
      : { top: 16, left: side, right: side, bottom: Math.min(height - box.top + 16, height - 136) };
    map.fitBounds(edges(copies.flat()), { padding, maxZoom: 17, animate });
  };

  /** Show a new area with the others, unless they are so far apart that it would be a dot. */
  const showWithOthers = (entry: Entry) => {
    const span = (points: Point[]) => {
      const [left, top, right, bottom] = edges(points);
      return Math.max(right - left, bottom - top);
    };
    const all = entries.map(({ outline }) => outline);
    const fit = all.every((outline) => span(outline) > span(all.flat()) / 8);
    bringIntoView(fit ? all : [entry.outline], true);
  };

  const findPeople = async (outline: Point[]): Promise<Counts> => {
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
    return { us, world: elsewhere?.population, versions: [usData?.version, worldVersion] };
  };

  /** What to show for the people counted in an outline. */
  const toFound = ({ us, world, versions }: Counts, outline: Point[]): Entry["found"] => {
    const people = us.population + (world ?? 0);
    const isEstimate = hasEstimate(world);
    // A number that is mostly guesswork at the edges isn't worth comparing.
    const vague = us.high - us.low > us.population / 2;
    const comparison = vague ? undefined : compare(people, isEstimate, outline);
    return { ...describe(us, world), comparison, people, isEstimate, versions };
  };

  /** Count the people in an area, and show them. */
  const count = async (entry: Entry) => {
    delete entry.failed;
    render(entries.length > 1 ? "" : undefined);
    try {
      const { outline } = entry;
      const counts = await findPeople(outline).catch((error: unknown) => {
        if (!(error instanceof Refused && error.status === 404)) throw error;
        forgetData();
        return findPeople(outline);
      });
      entry.found = toFound(counts, outline);
    } catch (error) {
      console.error(error);
      entry.failed = true;
    }
    if (!entries.includes(entry)) return; // It was replaced or removed.
    const several = entries.length > 1;
    render(several ? sentences(`${nameOf(entry)}: ${entry.found?.title ?? "the count didn't finish"}`) : undefined);
    if (several) status.textContent += ` ${sentences(headline.textContent!, note.textContent!)}`;
  };

  /** Take a finished shape: a new area, or `old` in a new size or place. */
  const accept = (shape: Shape, outline: Point[], old?: Entry, moved?: Pick<Entry, "origin" | "middle">) => {
    const slot = old?.slot ?? (adding ? freeSlot() : 0);
    const entry: Entry = { shape, outline, slot, name: old?.name, middle: moved?.middle ?? middle(outline), origin: moved?.origin };
    entries = old ? entries.map((other) => (other === old ? entry : other)) : adding ? [...entries, entry] : [entry];
    chosen = old && entry;
    if (entries.length === 1) chosen = entry;
    drawing = circleCenter = linkVersion = undefined;
    adding = false;
    setLink(""); // The address may still hold what was there before.
    drawAreas();
    void count(entry).then(() => {
      if (drawing || !entries.includes(entry)) return;
      if (old) bringIntoView([outline], true);
      else showWithOthers(entry);
    });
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
    accept({ ring }, toOutline(ring));
    return true;
  };

  const countCircle = (wanted: Circle): boolean => {
    const circle = tidyCircle(wanted);
    const outline = circleOutline(circle);
    if (!outline) {
      // Say it at the box, and leave the last result alone.
      radiusInput.setCustomValidity("That circle would reach the North or South Pole. Try a smaller radius.");
      radiusInput.reportValidity();
      return false;
    }
    accept({ circle }, outline, drawing ? undefined : chosen);
    return true;
  };

  /** Shows the area while it is moved. */
  let moving: { show(outline: Point[]): void; remove(): void } | undefined;
  /** Let go of the area, once `update` has put it on the map again. */
  const stopMoving = (update: () => void) => {
    held = stopDrawing = drawing = undefined;
    panel.classList.remove("moving");
    update();
    onceShapeShows(moving!.remove); // Any sooner, and it would flicker.
  };
  let target: { shape: Shape; outline: Point[]; middle: Point } | undefined;
  const handle = createHandle(map, {
    start(byKeyboard) {
      const entry = chosen!;
      held = entry;
      drawing = "move";
      entry.origin ??= {
        outline: toOutline(addPoints(entry.outline.flatMap(([lng, lat]) => toGrid(lng, lat)))),
        middle: entry.middle,
      };
      target = undefined;
      moving = drawMoving(map, COLORS[entry.slot]!);
      moving.show(entry.outline);
      stopDrawing = moving.remove;
      drawAreas();
      if (!byKeyboard) panel.classList.add("moving"); // It would be in the way.
    },
    move(to) {
      const { shape, origin } = held!;
      const circle = "circle" in shape && { ...shape.circle, center: to };
      const outline = circle ? circleOutline(circle) : moveOutline(origin!.outline, origin!.middle, to);
      const ring = outline?.flatMap(([lng, lat]) => toGrid(lng, lat));
      // Too near a pole, or too wide there: leave it where it last fit.
      if (outline && ring && !isWiderThanWorld(ring)) {
        target = { shape: circle ? { circle } : { ring }, outline, middle: to };
        moving!.show(outline);
      }
      return target?.middle ?? held!.middle;
    },
    drop() {
      const entry = held!;
      const to = target;
      if (!to) return stopMoving(drawAreas);
      if ("circle" in to.shape) {
        const circle = tidyCircle(to.shape.circle);
        const moved = { origin: entry.origin, middle: circle.center };
        return stopMoving(() => accept({ circle }, circleOutline(circle)!, entry, moved));
      }
      const [left, top, right, bottom] = edges(toOutline(to.shape.ring));
      const [[x0, y0], [x1, y1]] = [toGrid(left, top), toGrid(right, bottom)];
      const ring = tidyRing(to.shape.ring, Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / 2000);
      stopMoving(() => accept({ ring }, toOutline(ring), entry, { origin: entry.origin, middle: to.middle }));
    },
    cancel: () => cancelDrawing(),
  });

  /** Replace the areas with a link's. */
  const place = ({ shapes, names }: NonNullable<ReturnType<typeof readLink>>): Entry[] => {
    chosen = undefined;
    entries = shapes.map((shape, slot) => {
      const outline = outlineOf(shape)!;
      return { shape, outline, middle: middle(outline), slot, name: names[slot] };
    });
    return entries;
  };

  /** Show an example. Its numbers come with the page, so it needs no population data. */
  const openExample = ({ link, line }: Example) => {
    for (const [i, entry] of place(readLink(link)!).entries()) {
      entry.found = toFound(COUNTED[link]![i]!, entry.outline);
      if (line) entry.found!.comparison = line;
    }
    linkVersion = undefined;
    drawAreas();
    render();
    shareButton.focus(); // The button that was pressed is gone.
    bringIntoView(entries.map(({ outline }) => outline), true);
  };
  for (const example of EXAMPLES) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = example.label;
    button.addEventListener("click", () => openExample(example));
    exampleList.append(button);
  }

  /** Show the shapes in the address, if it has any. */
  const openLink = (link: ReturnType<typeof readLink>) => {
    if (!link) {
      const damaged = location.hash.length > 1;
      reset();
      if (damaged) {
        show({ title: "That link didn't work", brief: "It may have been cut short. Ask for it again, or draw your own shape." });
      }
      return;
    }
    const opened = place(link);
    linkVersion = link.version;
    drawAreas();
    void Promise.all(opened.map(count)).then(() => {
      if (!drawing && entries === opened) bringIntoView(entries.map(({ outline }) => outline), false);
    });
  };

  /** Get ready for a drawing, and return its color. */
  const startDrawing = (tool: "line" | "circle", title: string, brief: string): string => {
    stopDrawing?.();
    drawing = tool;
    handle.hide();
    panel.classList.add("drawing");
    panel.classList.remove("stroke");
    result.classList.remove("several");
    drawButton.hidden = circleButton.hidden = areaList.hidden = nameForm.hidden = exampleBox.hidden = true;
    switchButton.hidden = clearButton.hidden = false;
    switchButton.textContent = tool === "line" ? "Circle instead" : "Freehand instead";
    clearButton.textContent = "Cancel";
    radiusForm.hidden = tool === "line";
    show({ title, brief });
    // Start early; a failure is reported when counting.
    const view = map.getBounds();
    if (!WORLD_URL || nearUS([view.getWest(), view.getSouth(), view.getEast(), view.getNorth()])) {
      void loadData().catch(() => {});
    }
    void loadWorld()?.catch(() => {});
    return COLORS[adding ? freeSlot() : 0]!;
  };

  const startLine = () => {
    const prompt = ["Drag around an area", "Lift to finish. Two fingers move the map."] as const;
    const color = startDrawing("line", ...prompt);
    const load = loadEarly();
    const removeLine = drawLine(map, color, {
      change(line) {
        panel.classList.add("stroke"); // The prompt would be in the way.
        load(line);
      },
      cancel() {
        panel.classList.remove("stroke");
        show({ title: prompt[0], brief: prompt[1] }, "");
      },
      done(line) {
        if (!countLine(line)) return false;
        stopDrawing = undefined;
        onceShapeShows(removeLine); // Any sooner, and the line would flicker.
        return true;
      },
    });
    stopDrawing = removeLine;
  };

  const startCircle = (byKeyboard: boolean) => {
    const prompt = ["Drag out from the center", "Or type a radius to use the cross. Tap the map to move it."] as const;
    const color = startDrawing("circle", ...prompt);
    radiusInput.setCustomValidity("");
    const { center, remove } = drawCircle(map, color, unit, {
      change({ radius, unit }) {
        radiusInput.value = String(radius);
        show({ title: `${radius.toLocaleString("en-US")} ${unit}`, brief: "Lift to count." }, "");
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
    if (byKeyboard) radiusInput.select(); // Carry on from there.
  };

  drawButton.addEventListener("click", startLine);
  circleButton.addEventListener("click", (event) => startCircle(event.detail === 0));
  switchButton.addEventListener("click", (event) => {
    if (drawing === "circle") startLine();
    else startCircle(event.detail === 0);
  });
  compareButton.addEventListener("click", (event) => {
    adding = true;
    chosen = undefined;
    drawAreas();
    // Start with the tool used last. The other one is a tap away.
    if ("circle" in entries.at(-1)!.shape) startCircle(event.detail === 0);
    else startLine();
  });

  // The browser won't submit the form while there is a complaint about its radius.
  const forgive = () => radiusInput.setCustomValidity("");
  radiusInput.addEventListener("input", forgive);
  unitSelect.addEventListener("change", forgive);
  radiusForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const center = circleCenter?.() ?? (chosen && "circle" in chosen.shape && chosen.shape.circle.center);
    if (!center || !countCircle({ center, radius: radiusInput.valueAsNumber, unit: unit() })) return;
    stopDrawing?.();
    stopDrawing = undefined;
  });

  retryButton.addEventListener("click", () => {
    clearButton.focus(); // The button is about to go.
    for (const entry of entries) if (entry.failed) void count(entry);
  });
  moreButton.addEventListener("click", () => showDetails(!!detail.hidden));

  renameButton.addEventListener("click", () => {
    nameForm.hidden = !nameForm.hidden;
    nameInput.value = nameOf(chosen!);
    if (!nameForm.hidden) nameInput.select();
  });
  nameForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!chosen) return;
    const name = tidyName(nameInput.value);
    chosen.name = name === `Area ${chosen.slot + 1}` ? undefined : name;
    nameForm.hidden = true;
    drawAreas();
    render(`Renamed to ${nameOf(chosen)}.`);
    renameButton.focus();
  });
  removeButton.addEventListener("click", () => {
    const removed = nameOf(chosen!);
    entries = entries.filter((entry) => entry !== chosen);
    chosen = linkVersion = undefined;
    nameForm.hidden = true;
    setLink("");
    drawAreas();
    render(`${removed} removed.`);
    compareButton.focus();
  });

  shareButton.addEventListener("click", async () => {
    const url = location.href;
    const { title, comparison } = entries[0]!.found!;
    const live = title === "1 person" ? "lives" : "live";
    const text =
      entries.length > 1
        ? entries.map((entry) => `${nameOf(entry)}: ${entry.found!.title}.`)
        : [/ (person|people)$/.test(title) ? `${title} ${live} in this area.` : `${title}.`, comparison];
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
    const corners = link?.shapes.flatMap((shape) => outlineOf(shape)!);
    if (corners) map.jumpTo(map.cameraForBounds(edges(corners), { padding: firstPadding(), maxZoom: 17 })!);
    openLink(link);
  });

  clearButton.addEventListener("click", () => (drawing ? cancelDrawing() : reset()));
  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && drawing) cancelDrawing();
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
      paint: { "fill-color": ["get", "color"], "fill-opacity": 0.15 },
    });
    map.addLayer({
      id: "shape-line",
      type: "line",
      source: "shape",
      filter: ["==", ["geometry-type"], "Polygon"],
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": ["get", "color"], "line-width": LINE_WIDTH },
    });
    map.addLayer({
      id: "shape-name",
      type: "symbol",
      source: "shape",
      filter: ["==", ["geometry-type"], "Point"],
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Noto Sans Bold"],
        "text-size": 16,
        "text-offset": ["case", ["get", "chosen"], ["literal", [0, 2.25]], ["literal", [0, 0]]],
        "text-allow-overlap": true,
        "text-ignore-placement": true,
      },
      paint: { "text-color": ["get", "color"], "text-halo-color": "#fff", "text-halo-width": 2 },
    });
    drawButton.hidden = circleButton.hidden = false;
    if (location.hash.length > 1) openLink(readLink(location.hash));
    else render("");
  });
}

try {
  start();
} catch (error) {
  console.error(error);
  show({ title: "This browser can't show the map", brief: "It needs WebGL, which is unavailable here." });
}
