import type { Feature } from "geojson";
import { Map, NavigationControl, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { COLORS, overlapNote, sideBySide } from "./areas";
import { boxBetween } from "./box";
import type { Point, Unit } from "./circle";
import { BASE_STYLE_URL, DATA_SET, DATA_URL, EARLY_TILES, KEPT_TILES, MAX_TILES, WORLD_URL } from "./config";
import { compare } from "./compare";
import { signedArea } from "./count/area";
import { TileCache } from "./count/cache";
import { countAnywhere, GRID_SIZE, isWiderThanWorld, peopledTiles, ringPerWorld, toGrid, toOutline, type Count, type Grid } from "./count/count";
import { openDataAt } from "./count/data";
import { COUNTED, EXAMPLES, type Example } from "./examples";
import { Refused } from "./count/download";
import { countWorld, openWorldAt, type World } from "./count/world";
import { drawLine, drawMoving, drawSized, growCircle, LINE_WIDTH } from "./draw";
import { createHandle } from "./handle";
import { MAX_SHAPES, readLink, tidyName, tidyRing, tidySized, writeLink } from "./link";
import { addPoints, moveOutline } from "./move";
import { nearUS, regionOf } from "./region";
import { describe, hasEstimate, type Counts, type Result } from "./result";
import { centerOf, outlineOf, sizeOf, withCenter, type Shape, type Sized } from "./shape";

// Without this, the production build leaves out the file that MapLibre loads tiles with.
setWorkerUrl(workerUrl);

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const drawButton = find<HTMLButtonElement>("#draw");
const circleButton = find<HTMLButtonElement>("#circle");
const boxButton = find<HTMLButtonElement>("#box");
const toolButtons = { line: drawButton, circle: circleButton, box: boxButton };
const buttons = find("#buttons");
type Tool = keyof typeof toolButtons;
const clearButton = find<HTMLButtonElement>("#clear");
const sizeForm = find<HTMLFormElement>("#size-form");
const sizeInput = find<HTMLInputElement>("#size");
const sizeLabel = find("#size-label");
const heightLabel = find("#height-label");
const heightInput = find<HTMLInputElement>("#height");
const unitSelect = find<HTMLSelectElement>("#unit");
const panel = find("#panel");
const result = find("#result");
const headline = find("#headline");
const comparison = find("#comparison");
const brief = find("#brief");
const note = find("#note");
const retryButton = find<HTMLButtonElement>("#retry");
const areaList = find("#areas");
const ideasButton = find<HTMLButtonElement>("#ideas");
const exampleBox = find("#examples");
const exampleList = find("#example-list");
const nameForm = find<HTMLFormElement>("#name-form");
const nameInput = find<HTMLInputElement>("#name");
const actions = find("#actions");
const shareButton = find<HTMLButtonElement>("#share");
const compareButton = find<HTMLButtonElement>("#compare");
const copyButton = find<HTMLButtonElement>("#copy");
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

/** Remember that someone has seen the introduction, so it doesn't greet them every time. */
const SEEN = "drawpopmap-seen";
function wasSeen(): boolean {
  try {
    return localStorage.getItem(SEEN) !== null;
  } catch {
    return false; // Some browsers block it.
  }
}
function rememberSeen(): void {
  try {
    localStorage.setItem(SEEN, "1");
  } catch {
    // Then they will see it again next time.
  }
}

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

/** Show the box for typing a size, for a circle or a box, or hide it. */
function showSize(tool: "circle" | "box" | undefined, shape?: Sized): void {
  sizeForm.hidden = !tool;
  if (!tool) return;
  sizeLabel.textContent = tool === "circle" ? "Radius" : "Width";
  sizeLabel.classList.toggle("unseen", tool === "box"); // "3 × 5 miles" says enough.
  heightLabel.hidden = heightInput.hidden = heightInput.disabled = tool === "circle";
  if (!shape) return;
  if ("circle" in shape) sizeInput.value = String(shape.circle.radius);
  else [sizeInput.value, heightInput.value] = [String(shape.box.width), String(shape.box.height)];
  unitSelect.value = ("circle" in shape ? shape.circle : shape.box).unit;
}

/** Which tool made a shape. */
const toolOf = (shape: Shape) => ("ring" in shape ? "line" : "circle" in shape ? "circle" : "box");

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
  let introOpen = !wasSeen(); // Whether the introduction and examples show while the map is empty.
  let adding = false; // Whether the shape being drawn joins the others or takes their place.
  let drawing: Tool | "move" | undefined;
  let held: Entry | undefined; // The area being moved, which is off the map until it is dropped.
  let stopDrawing: (() => void) | undefined;
  /** Where the shape being drawn has its center, if it has a size. */
  let drawnCenter: (() => Point) | undefined;

  const nameOf = ({ name, slot }: Entry) => name ?? `Area ${slot + 1}`;
  /** The first color that no area has. */
  const freeSlot = () => COLORS.findIndex((_, slot) => !entries.some((entry) => entry.slot === slot));

  const handleSpot = (shape: Shape, outline: Point[]) => ("ring" in shape ? middle(outline) : centerOf(shape));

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

  /** The introduction has done its job, and stays away until someone asks for the examples. */
  const closeIntro = () => {
    introOpen = false;
    rememberSeen();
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
    if (chosen) handle.show({ ...chosen, color: COLORS[chosen.slot]!, name: several ? nameOf(chosen) : "this area", named: several });
    else handle.hide();
    result.classList.toggle("several", several);
    exampleBox.hidden = entries.length > 0;
    ideasButton.hidden = entries.length > 0;
    ideasButton.setAttribute("aria-expanded", String(introOpen));
    if (entries.length) closeIntro();
    buttons.classList.remove("drawing");
    for (const button of Object.values(toolButtons)) {
      button.hidden = several;
      button.removeAttribute("aria-pressed");
    }
    clearButton.hidden = !entries.length;
    clearButton.textContent = several ? "Clear all" : "Clear";
    compareButton.textContent = several ? "Add another" : "Compare";
    areaList.hidden = !several;
    if (!several) nameForm.hidden = true;
    if (chosen && !("ring" in chosen.shape)) {
      showSize("circle" in chosen.shape ? "circle" : "box", chosen.shape);
      sizeInput.setCustomValidity("");
    } else showSize(undefined);
    if (!entries.length) {
      show(INTRO, introOpen ? spoken : "");
      result.hidden = !introOpen;
      return;
    }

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
      else show({ ...found, note: sentences(...notes), buttons: [shareButton, compareButton, copyButton, moreButton] }, spoken);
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
          ...(chosen && entries.length < MAX_SHAPES ? [copyButton] : []),
          ...(chosen?.found ? [moreButton] : []),
        ],
      },
      spoken,
    );
  };

  const endDrawing = () => {
    stopDrawing?.();
    stopDrawing = drawing = drawnCenter = held = undefined;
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

  /** Show a new or changed area with the others, unless they are so far apart that it would be a dot. */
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

  /**
   * Take a finished shape: a new area, or `old` in a new size or place. If it was `moved` there,
   * it stays chosen, so that it can be moved again.
   */
  const accept = (shape: Shape, outline: Point[], old?: Entry, moved?: Pick<Entry, "origin" | "middle">) => {
    const slot = old?.slot ?? (adding ? freeSlot() : 0);
    const entry: Entry = { shape, outline, slot, name: old?.name, middle: moved?.middle ?? handleSpot(shape, outline), origin: moved?.origin };
    entries = old ? entries.map((other) => (other === old ? entry : other)) : adding ? [...entries, entry] : [entry];
    chosen = old || moved ? entry : undefined;
    if (entries.length === 1) chosen = entry;
    drawing = drawnCenter = linkVersion = undefined;
    adding = false;
    setLink(""); // The address may still hold what was there before.
    drawAreas();
    void count(entry).then(() => {
      if (!drawing && entries.includes(entry)) showWithOthers(entry);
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

  const countSized = (wanted: Sized): boolean => {
    const shape = tidySized(wanted);
    const outline = outlineOf(shape);
    if (!outline) {
      // Say it at the box, and leave the last result alone.
      sizeInput.setCustomValidity("That doesn't fit on the map there. Try a smaller size.");
      sizeInput.reportValidity();
      return false;
    }
    accept(shape, outline, drawing ? undefined : chosen);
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
  interface Target {
    shape: Shape;
    outline: Point[];
    middle: Point;
  }
  let target: Target | undefined;

  /** An area somewhere else, or nothing if it doesn't fit there: too near a pole, or too wide. */
  const moveArea = (entry: Entry, to: Point): Target | undefined => {
    entry.origin ??= {
      outline: toOutline(addPoints(entry.outline.flatMap(([lng, lat]) => toGrid(lng, lat)))),
      middle: entry.middle,
    };
    const { shape, origin } = entry;
    const sized = !("ring" in shape) && withCenter(shape, to);
    const outline = sized ? outlineOf(sized) : moveOutline(origin.outline, origin.middle, to);
    const ring = outline?.flatMap(([lng, lat]) => toGrid(lng, lat));
    return outline && ring && !isWiderThanWorld(ring) ? { shape: sized || { ring }, outline, middle: to } : undefined;
  };

  /** Count `entry` where it was moved to. It takes the place of `old`, or joins the others. */
  const settle = (entry: Entry, to: Target, old?: Entry) => {
    if (!("ring" in to.shape)) {
      const shape = tidySized(to.shape);
      return accept(shape, outlineOf(shape)!, old, { middle: centerOf(shape) });
    }
    const [left, top, right, bottom] = edges(toOutline(to.shape.ring));
    const [[x0, y0], [x1, y1]] = [toGrid(left, top), toGrid(right, bottom)];
    const ring = tidyRing(to.shape.ring, Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / 2000);
    accept({ ring }, toOutline(ring), old, { origin: entry.origin, middle: to.middle });
  };

  /** Find room next to an area for a copy of it. */
  const besideArea = (entry: Entry): Target => {
    const boxOf = (points: Point[]) =>
      edges(points.map((point): Point => {
        const { x, y } = map.project(point);
        return [x, y];
      }));
    const [left, top, right, bottom] = boxOf(entry.outline);
    const taken = entries.map(({ outline }) => boxOf(outline));
    const { x, y } = map.project(entry.middle);
    const [across, down] = [Math.max((right - left) * 1.08, right - left + 12), Math.max((bottom - top) * 1.08, bottom - top + 12)];
    const [sideways, upright] = [[[across, 0], [-across, 0]], [[0, down], [0, -down]]] as [number, number][][];
    // Along its shorter side, so that both fit on the screen.
    const ways = across <= down * 1.3 ? [...sideways!, ...upright!] : [...upright!, ...sideways!];
    let first: Target | undefined;
    for (const far of [1, 1.2, 1.5, 2.1, 3.2]) {
      for (const [dx, dy] of ways) {
        const to = moveArea(entry, map.unproject([x + dx * far, y + dy * far]).toArray() as Point);
        if (!to) continue;
        first ??= to;
        const [l, t, r, b] = boxOf(to.outline);
        if (taken.every((box) => l >= box[2] || r <= box[0] || t >= box[3] || b <= box[1])) return to;
      }
    }
    return first ?? moveArea(entry, entry.middle)!;
  };

  const handle = createHandle(map, {
    start(byKeyboard) {
      const entry = chosen!;
      held = entry;
      drawing = "move";
      target = undefined;
      moving = drawMoving(map, COLORS[entry.slot]!);
      moving.show(entry.outline);
      stopDrawing = moving.remove;
      drawAreas();
      if (!byKeyboard) panel.classList.add("moving"); // It would be in the way.
    },
    move(to) {
      const moved = moveArea(held!, to);
      // If it doesn't fit, leave it where it last did.
      if (moved) moving!.show((target = moved).outline);
      return target?.middle ?? held!.middle;
    },
    drop() {
      const entry = held!;
      const to = target;
      stopMoving(() => (to ? settle(entry, to, entry) : drawAreas()));
    },
    cancel: () => cancelDrawing(),
  });

  /** Replace the areas with a link's. */
  const place = ({ shapes, names }: NonNullable<ReturnType<typeof readLink>>): Entry[] => {
    chosen = undefined;
    entries = shapes.map((shape, slot) => {
      const outline = outlineOf(shape)!;
      return { shape, outline, middle: handleSpot(shape, outline), slot, name: names[slot] };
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
  ideasButton.addEventListener("click", () => {
    introOpen = !introOpen;
    render();
  });
  // Touching the map puts the introduction out of the way.
  map.getCanvas().addEventListener("pointerdown", () => {
    if (!introOpen || entries.length || drawing) return;
    closeIntro();
    render("");
  });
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
  const startDrawing = (tool: Tool, title: string, brief: string): string => {
    stopDrawing?.();
    drawing = tool;
    handle.hide();
    panel.classList.add("drawing");
    panel.classList.remove("stroke");
    result.classList.remove("several");
    areaList.hidden = nameForm.hidden = exampleBox.hidden = ideasButton.hidden = true;
    closeIntro();
    buttons.classList.add("drawing");
    for (const [name, button] of Object.entries(toolButtons)) {
      button.hidden = false;
      button.setAttribute("aria-pressed", String(name === tool));
    }
    clearButton.hidden = false;
    clearButton.textContent = "Cancel";
    showSize(tool === "line" ? undefined : tool);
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

  const startSized = (tool: "circle" | "box", byKeyboard: boolean) => {
    const prompt =
      tool === "circle"
        ? (["Drag out from the center", "Or type a radius. Tap the map to move the cross."] as const)
        : (["Drag from corner to corner", "Or type a size. Tap the map to move the cross."] as const);
    const color = startDrawing(tool, prompt[0], prompt[1]);
    sizeInput.setCustomValidity("");
    const grow = (from: Point, to: Point, evenly: boolean): Sized | undefined => {
      if (tool === "circle") return growCircle(from, to, unit());
      const box = boxBetween(from, to, unit(), evenly);
      return box.width && box.height ? { box } : undefined;
    };
    const { center, remove } = drawSized(map, color, grow, {
      change(shape) {
        showSize(tool, shape);
        const isSquare = "box" in shape && shape.box.width === shape.box.height;
        show({ title: sizeOf(shape), brief: isSquare ? "A square. Lift to count." : "Lift to count." }, "");
      },
      tap: () => show({ title: `Set the ${tool === "circle" ? "radius" : "size"}`, brief: prompt[0].replace("Drag", "Type it below, or drag") + "." }),
      done(shape) {
        if (!countSized(shape)) return;
        stopDrawing = undefined;
        onceShapeShows(remove);
      },
    });
    stopDrawing = remove;
    drawnCenter = center;
    if (byKeyboard) sizeInput.select(); // Carry on from there.
  };
  const startTool = (tool: Tool, byKeyboard: boolean) => (tool === "line" ? startLine() : startSized(tool, byKeyboard));

  for (const [tool, button] of Object.entries(toolButtons)) {
    button.addEventListener("click", (event) => startTool(tool as Tool, event.detail === 0));
  }
  compareButton.addEventListener("click", (event) => {
    adding = true;
    chosen = undefined;
    drawAreas();
    // Start with the tool used last. The other one is a tap away.
    startTool(toolOf(entries.at(-1)!.shape), event.detail === 0);
  });

  copyButton.addEventListener("click", (event) => {
    const from = chosen!;
    adding = true;
    settle(from, besideArea(from));
    showWithOthers(chosen!);
    handle.point(event.detail === 0);
  });

  // The browser won't submit the form while there is a complaint about its radius.
  const forgive = () => sizeInput.setCustomValidity("");
  sizeInput.addEventListener("input", forgive);
  heightInput.addEventListener("input", forgive);
  unitSelect.addEventListener("change", forgive);
  sizeForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const center = drawnCenter?.() ?? (chosen && !("ring" in chosen.shape) && centerOf(chosen.shape));
    if (!center) return;
    const size = sizeInput.valueAsNumber;
    const isBox = !heightInput.hidden;
    const box = { center, width: size, height: heightInput.valueAsNumber, unit: unit() };
    if (!countSized(isBox ? { box } : { circle: { center, radius: size, unit: unit() } })) return;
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
