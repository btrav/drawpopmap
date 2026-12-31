import type { Feature, MultiPolygon } from "geojson";
import { Map, NavigationControl, Popup, setWorkerUrl, type ExpressionSpecification, type GeoJSONSource } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { COLORS, overlapNote, sideBySide } from "./areas";
import { keepLayers, loadBackup, whenDown } from "./backup";
import { showRegions } from "./borders";
import { boxBetween } from "./box";
import { circleOutline, type Point, type Unit } from "./circle";
import { edges, findDots, findPeople, loadTiles, prepare } from "./client";
import { BACKUP_URL, BASE_STYLE_URL, DATA_SET, WORLD_URL } from "./config";
import { compare } from "./compare";
import { signedArea } from "./count/area";
import { GRID_SIZE, isWiderThanWorld, toGrid, toOutline } from "./count/count";
import type { Dots } from "./count/dots";
import { COUNTED, EXAMPLES, FIRST_EXAMPLES, type Example } from "./examples";
import { areaInWords, areaOf, describeDensity } from "./ground";
import { makePicture } from "./picture";
import { searchBox } from "./search-box";
import { drawLine, drawMoving, drawSized, growCircle, LINE_WIDTH } from "./draw";
import { createHandle } from "./handle";
import { MAX_SHAPES, readLink, tidyName, tidyRing, tidySized, writeLink } from "./link";
import { addPoints, moveOutline } from "./move";
import { getPlace, loadPlace, loadShapes, placesAt, preparePlaces, type Place } from "./pick";
import { nearUS, regionOf } from "./region";
import { describe, describeDot, describePlace, hasEstimate, type Counts, type Result } from "./result";
import { centerOf, frameOf, isSized, outlineOf, sizeOf, withCenter, type Shape, type Sized } from "./shape";
import { areaColor, areaVariable, colorsOf, haloColor, isDark, recolor, themeButton, themed } from "./theme";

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
const areaLine = find("#area");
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
const pictureButton = find<HTMLButtonElement>("#picture");
const moreButton = find<HTMLButtonElement>("#more");
const switchUnitButton = find<HTMLButtonElement>("#switch-unit");
const shared = find("#shared");
const detail = find("#detail");
const lines = find("#lines");
const status = find("#status");

interface Message {
  title: string;
  brief?: string;
  comparison?: string | undefined;
  /** How big the area is, if they asked to see it. */
  area?: string | undefined;
  /** Something the person should know that isn't part of the result. */
  note?: string;
  /** What "Details" opens. */
  lines?: string[];
  buttons?: HTMLElement[];
}

const INTRO: Message = {
  title: "How many people live there?",
  brief: "Draw around any place on Earth, or tap a state or country.",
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
  areaLine.textContent = message.area ?? "";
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
  const { title, comparison: compared, area, brief: source, note: extra } = message;
  if (spoken !== "") status.textContent = spoken ?? sentences(title, compared, area, source, extra);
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
const toolOf = (shape: Shape) => ("circle" in shape ? "circle" : "box" in shape ? "box" : "line");

/** The corners to fit on the screen to show some shapes, or nothing if any of them has none. */
function framesOf(shapes: Shape[]): Point[] | undefined {
  const frames = shapes.map(frameOf);
  return frames.every((frame) => !!frame) ? frames.flat() : undefined;
}

const { bounds, onlyCounts } = DATA_SET;
const [west, south, east, north] = bounds;

/** How often to start loading tiles while a line is drawn. Tiles asked for together share requests. */
const EARLY_PAUSE = 200;
/** How far the dot of a busy place reaches, compared with the width of the tiles that dots stand for. */
const DOT_SIZE = 0.5;
/** The smallest and biggest radius of a dot on screen, in pixels. */
const DOT_RADIUS = [1, 14] as const;
/** A tap this many pixels away from a dot still finds it. */
const DOT_REACH = 14;
/** A tap this many pixels away from a country still finds it. */
const TAP_REACH = 12;
/** How wide the line of a state or country is. A thick one would fill in fjords. */
const PLACE_WIDTH = 1.5;
/** From here in, a tap offers the state or region before the country, if it is at least so many pixels wide. */
const [STATE_ZOOM, STATE_WIDTH] = [2.5, 12];
/** Names that sound wrong without "the" before them. */
const NEEDS_THE =
  /^(United|Netherlands|Philippines|Bahamas|Maldives|Central African|Czech Rep|Democratic|Dominican Rep|Republic|UN |Isle of|State of|Basque|Azores|West Bank|Free State)|(Islands|Archipelago|Highlands|Peninsula|Territory|Territories|District|Districts|Community|Plain|Region|Dependencies|Cape|Oblast)(,|$)/;
/** A finger that rests for this many milliseconds has slowed down. */
const SLOW = 80;

/**
 * Start loading tiles as the line enters them, so most are here when the finger lifts.
 * Returns a function to call each time the line grows.
 */
function loadEarly(): (line: Point[]) => void {
  let used = 0; // Points of the line already dealt with.
  let last = 0;
  return (line) => {
    if (line.length < used) used = 0; // A new line.
    if (performance.now() - last < EARLY_PAUSE) return;
    last = performance.now();
    const there = line.slice(Math.max(0, used - 1));
    // Back again, or it would be closed with a shortcut.
    loadTiles([...there, ...there.slice(1, -1).reverse()], used === 0);
    used = line.length;
  };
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

/** Show the map, or say why it can't be shown. */
export function start(): void {
  try {
    openMap();
  } catch (error) {
    console.error(error);
    show({ title: "This browser can't show the map", brief: "It needs WebGL, which is unavailable here." });
  }
}

const AREA_UNIT = "drawpopmap-area-unit";
/** The unit for areas that they picked on an earlier visit, or the usual one where they are. */
function firstAreaUnit(usual: Unit): Unit {
  try {
    const saved = localStorage.getItem(AREA_UNIT);
    if (saved === "miles" || saved === "km") return saved;
  } catch {
    // Some browsers block it.
  }
  return usual;
}

/** What the page itself puts on the map. */
const OWN_SOURCES = ["coverage", "shape", "dots", "square"];

function openMap(): void {
  const linked = readLink(location.hash);
  const corners = linked && framesOf(linked.shapes);
  const home = regionOf(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const region = WORLD_URL ? home : undefined;
  let areaUnit = firstAreaUnit(home.areaUnit);
  if (region) unitSelect.value = region.unit;
  const map = new Map({
    container: "map",
    ...(corners
      ? { bounds: edges(corners), fitBoundsOptions: { padding: firstPadding(), maxZoom: 17 } }
      : region?.center
        ? { center: region.center, zoom: 4 }
        : { bounds, fitBoundsOptions: { padding: 24 } }),
  });
  let mapColors: ReturnType<typeof colorsOf> = [];
  map.setStyle(BASE_STYLE_URL, {
    transformStyle: (_, original) => {
      const style = showRegions(original);
      mapColors = colorsOf(style);
      return themed(style);
    },
  });
  map.addControl(new NavigationControl({ showCompass: false }));
  map.addControl(
    themeButton(() => {
      if (!styleLoaded) return;
      recolor(map, mapColors);
      map.setPaintProperty("shape-name", "text-halo-color", haloColor());
      drawAreas();
    }),
  );

  let styleLoaded = false;
  map.on("error", ({ error }) => console.error(error));

  let isBackup = false; // Whether the simple map is showing.
  whenDown(map, OWN_SOURCES, async () => {
    try {
      const backup = await loadBackup(BACKUP_URL);
      isBackup = true;
      mapColors = colorsOf(backup);
      map.once("style.load", () => {
        if (styleLoaded) drawAreas(); // In case they changed in the moment without a style.
      });
      // MapLibre would wait for the first style before changing to another one, and it may never come.
      const old = styleLoaded ? map.getStyle() : undefined;
      map.setStyle(keepLayers(old, themed(backup), OWN_SOURCES), { diff: false });
    } catch (error) {
      console.error(error);
      if (!styleLoaded) show({ title: "The map couldn't load", brief: "Check your connection and reload the page." });
    }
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
    /** The state or country it is, if it was picked and not drawn. */
    place?: Place | undefined;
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
    /** Where the people in it live, once that is known. */
    dots?: Dots;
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

  const nameOf = ({ name, place, slot }: Entry) => name ?? place?.name ?? `Area ${slot + 1}`;
  /** The first color that no area has. */
  const freeSlot = () => COLORS.findIndex((_, slot) => !entries.some((entry) => entry.slot === slot));

  const handleSpot = (shape: Shape, outline: Point[]) =>
    isSized(shape) ? centerOf(shape) : middle("place" in shape ? getPlace(shape.place)!.main : outline);
  const frameFor = ({ shape }: Entry) => frameOf(shape)!;

  const drawn = ({ parts }: Place): MultiPolygon => ({
    type: "MultiPolygon",
    coordinates: parts.map((rings) => rings.map((ring) => [...ring, ring[0]!])),
  });

  /** Put the areas on the map, with their names if there are several. */
  const drawAreas = () => {
    const features = entries.filter((entry) => entry !== held).flatMap((entry): Feature[] => {
      const properties = { width: entry.place ? PLACE_WIDTH : LINE_WIDTH, color: areaColor(entry.slot), name: nameOf(entry), chosen: entry === chosen && !entry.place };
      const { outline, place } = entry;
      const area: Feature = {
        type: "Feature",
        properties,
        geometry: place ? drawn(place) : { type: "Polygon", coordinates: [[...outline, outline[0]!]] },
      };
      const label: Feature = {
        type: "Feature",
        properties,
        geometry: { type: "Point", coordinates: entry.middle },
      };
      return entries.length > 1 ? [area, label] : [area];
    });
    map.getSource<GeoJSONSource>("shape")?.setData({ type: "FeatureCollection", features });
    drawDots();
  };

  const drawDots = () => {
    closeDot();
    const features = entries.filter((entry) => entry !== held).flatMap(({ dots, slot }): Feature[] => {
      if (!dots) return [];
      // Compare with a busy place, not the busiest, or one huge city would shrink all the others.
      const sorted = dots.dots.map(({ people }) => people).sort((a, b) => a - b);
      const busy = sorted[Math.floor(sorted.length * 0.95)]!;
      return dots.dots.map(({ at, people }) => ({
        type: "Feature",
        // The area of a dot shows its people. The radius is in pixels at zoom 0, where the world is 512 wide.
        properties: { color: areaColor(slot), people, zoom: dots.zoom, isRough: dots.isRough, lng: at[0], lat: at[1], radius: (DOT_SIZE * Math.min(1.5, Math.sqrt(people / busy)) * 512) / 2 ** dots.zoom },
        geometry: { type: "Point", coordinates: at },
      }));
    });
    map.getSource<GeoJSONSource>("dots")?.setData({ type: "FeatureCollection", features });
  };

  /** Says how many people a dot stands for. */
  const dotTip = new Popup({ closeButton: false, closeOnClick: false, focusAfterOpen: false, className: "dot-tip", offset: 10 });
  const closeDot = () => {
    if (!dotTip.isOpen()) return;
    dotTip.remove();
    map.getSource<GeoJSONSource>("square")?.setData({ type: "FeatureCollection", features: [] });
  };

  /** The dot at or near a spot on the screen. */
  const dotAt = ({ x, y }: { x: number; y: number }) => {
    const reach = DOT_RADIUS[1] + DOT_REACH;
    const near = map.queryRenderedFeatures([[x - reach, y - reach], [x + reach, y + reach]], { layers: ["dots"] });
    let best: { lng: number; lat: number; people: number; zoom: number; isRough: boolean; color: string } | undefined;
    let least = DOT_REACH;
    for (const { properties } of near) {
      const { lng, lat, radius } = properties as { lng: number; lat: number; radius: number };
      // The map can be scrolled round the globe, so look at the copy that is under the finger.
      const turns = Math.round((map.unproject([x, y]).lng - lng) / 360);
      const at = map.project([lng + turns * 360, lat]);
      const shown = Math.min(DOT_RADIUS[1], Math.max(DOT_RADIUS[0], radius * 2 ** map.getZoom()));
      const away = Math.hypot(at.x - x, at.y - y) - shown;
      if (away >= least) continue;
      least = away;
      best = { ...(properties as NonNullable<typeof best>), lng: lng + turns * 360 };
    }
    return best;
  };

  /** Show the number of a dot, and outline the square whose people it stands for. */
  const openDot = ({ lng, lat, people, zoom, isRough, color }: NonNullable<ReturnType<typeof dotAt>>) => {
    const size = GRID_SIZE / 2 ** zoom;
    const [left, top] = toGrid(lng, lat).map((n) => Math.floor(n / size) * size) as [number, number];
    const corners = toOutline([left, top, left + size, top, left + size, top + size, left, top + size]);
    map.getSource<GeoJSONSource>("square")?.setData({
      type: "Feature",
      properties: { color },
      geometry: { type: "Polygon", coordinates: [[...corners, corners[0]!]] },
    });
    status.textContent = describeDot(people, isRough);
    dotTip.setText(status.textContent).setLngLat([lng, lat]).addTo(map);
  };

  /** Show where the people in an area live. */
  const addDots = async (entry: Entry) => {
    const { outline, place } = entry;
    try {
      const dots = await findDots(outline, place && (place.counts.world ? "world" : "us"));
      if (!entries.includes(entry) || entry.outline !== outline) return;
      entry.dots = dots;
      drawDots();
    } catch (error) {
      console.error(error); // The number is what matters, so don't bother anyone.
    }
  };

  /** Square meters. */
  const extentOf = ({ outline, place }: Entry) => (place ? place.km2 * 1e6 : areaOf(outline));
  /** How big an area is, in words. */
  const sizeInWords = (entry: Entry) => areaInWords(extentOf(entry), areaUnit);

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
        button.style.setProperty("--color", areaVariable(slot));
        button.style.setProperty("--share", `${((found?.people ?? 0) / most) * 100}%`);
        button.setAttribute("aria-pressed", String(entry === chosen));
        const number = found?.title.replace(/ (people|person|here)$/, "");
        const name = part("name", nameOf(entry));
        name.append(part("size", sizeInWords(entry)));
        button.append(
          part("swatch"),
          name,
          part("number", number ?? (failed ? "Didn't finish" : "Counting…")),
          part("bar"),
        );
        button.addEventListener("click", () => {
          chosen = entry === chosen ? undefined : entry;
          nameForm.hidden = true;
          render("");
          drawAreas(); // Its name makes way for the handle.
          if (chosen) bringIntoView([frameFor(entry)], true);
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
    if (chosen && !chosen.place) handle.show({ ...chosen, color: areaVariable(chosen.slot), name: several ? nameOf(chosen) : "this area", named: several });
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
    if (chosen && isSized(chosen.shape)) {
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
      else show({ ...found, title: titleOf(chosen!), area: sizeInWords(chosen!), lines: detailsOf(chosen!), note: sentences(...notes), buttons: [shareButton, pictureButton, compareButton, copyButton, moreButton] }, spoken);
      return;
    }
    listAreas();
    const areas = entries.map((entry) => ({
      name: nameOf(entry),
      people: entry.found?.people ?? 0,
      isEstimate: !!entry.found?.isEstimate,
      ring: entry.outline.flatMap(([lng, lat]) => toGrid(lng, lat)),
      place: entry.place?.id,
    }));
    show(
      {
        title: (isCounted && sideBySide(areas)) || "",
        comparison: chosen?.found?.comparison,
        lines: [
          ...(chosen ? detailsOf(chosen) : []),
          ...(overlapNote(areas) ? ["People where areas overlap are counted in each of them."] : []),
        ],
        note: sentences(overlapNote(areas), ...notes, hasFailed ? failure : ""),
        buttons: [
          ...(hasFailed ? [retryButton] : []),
          ...(isCounted && !chosen ? [shareButton, pictureButton] : []),
          ...(entries.length < MAX_SHAPES && !chosen ? [compareButton] : []),
          ...(chosen ? [renameButton, removeButton] : []),
          ...(chosen && entries.length < MAX_SHAPES ? [copyButton] : []),
          ...((chosen ? chosen.found : isCounted) ? [moreButton] : []),
        ],
      },
      spoken,
    );
  };

  /** The number of an area that is alone, with its name if it is a state or country. */
  const titleOf = ({ place, found }: Entry) => (place ? `${place.name}: ${found!.title}` : found!.title);

  const endDrawing = () => {
    pickTip.remove();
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

  /** Move the map if shapes are partly hidden, by the panel for example, or too small to see. `always` fills the screen with them. */
  const bringIntoView = (outlines: Point[][], animate: boolean, always = false) => {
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
    if (isInside && !covered && size > 40 && !always) return;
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
    const all = entries.map(frameFor);
    const fit = all.every((frame) => span(frame) > span(all.flat()) / 8);
    bringIntoView(fit ? all : [frameFor(entry)], true);
  };

  /** What is behind the Details button. */
  const detailsOf = (entry: Entry): string[] => {
    const { found } = entry;
    if (!found) return [];
    return [describeDensity(extentOf(entry), areaUnit, found.people, found.isEstimate), ...found.lines];
  };

  /** What to show for the people counted in an outline. */
  const toFound = (counts: Counts, outline: Point[], isPlace = false): Entry["found"] => {
    const { us, world, versions } = counts;
    const people = us.population + (world ?? 0);
    const isEstimate = hasEstimate(world);
    // A number that is mostly guesswork at the edges isn't worth comparing.
    const vague = us.high - us.low > us.population / 2;
    const comparison = vague ? undefined : compare(people, isEstimate, outline);
    return { ...(isPlace ? describePlace(counts) : describe(us, world)), comparison, people, isEstimate, versions };
  };

  /** Count the people in an area, and show them. */
  const count = async (entry: Entry) => {
    delete entry.failed;
    if (entry.place) entry.found = toFound(entry.place.counts, entry.outline, true); // That was done ahead of time.
    render(entries.length > 1 ? "" : undefined);
    try {
      const { outline } = entry;
      entry.found ??= toFound(await findPeople(outline), outline);
    } catch (error) {
      console.error(error);
      entry.failed = true;
    }
    if (!entries.includes(entry)) return; // It was replaced or removed.
    const several = entries.length > 1;
    render(several ? sentences(`${nameOf(entry)}: ${entry.found?.title ?? "the count didn't finish"}`) : undefined);
    if (several) status.textContent += ` ${sentences(headline.textContent!, note.textContent!)}`;
    if (entry.found) void addDots(entry);
  };

  /**
   * Take a finished shape: a new area, or `old` in a new size or place. If it was `moved` there,
   * it stays chosen, so that it can be moved again.
   */
  const accept = (shape: Shape, outline: Point[], old?: Entry, moved?: Pick<Entry, "origin" | "middle">) => {
    const slot = old?.slot ?? (adding ? freeSlot() : 0);
    const place = "place" in shape ? getPlace(shape.place) : undefined;
    const entry: Entry = { shape, outline, place, slot, name: old?.name, middle: moved?.middle ?? handleSpot(shape, outline), origin: moved?.origin };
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
      if (line.length === 1) void offerAt(map.project(line[0]!)); // A tap.
      return refuse("That shape was too small", "Drag around an area in one stroke. Two fingers move the map.");
    }
    if (isWiderThanWorld(ring)) {
      return refuse("That shape is wider than the world", "Zoom in, so the map shows each place only once.");
    }
    accept({ ring }, toOutline(ring));
    return true;
  };

  /** A small box with buttons for counting the states and countries at a spot. */
  const pickTip = new Popup({ closeButton: false, className: "pick", offset: 10, maxWidth: "18rem" });
  let tapped = 0;

  /** Offer to count some places. Nothing changes until a button is pressed. */
  const offer = (at: Point, places: Place[]) => {
    const isAdding = adding || entries.length > 1;
    const news = places.filter(({ id }) => !entries.some((entry) => entry.place?.id === id));
    if (!news.length || drawing === "move" || (isAdding && entries.length === MAX_SHAPES)) return;
    const take = (place: Place, joins: boolean) => {
      pickTip.remove();
      endDrawing();
      adding = joins;
      accept({ place: place.id }, place.outline);
      (joins ? compareButton : shareButton).focus();
    };
    const box = document.createElement("div");
    box.style.display = "contents";
    for (const place of news) {
      const row = document.createElement("div");
      row.className = "row";
      const button = (word: string, joins: boolean, isShort: boolean) => {
        const made = document.createElement("button");
        made.type = "button";
        const name = `${NEEDS_THE.test(place.name) ? "the " : ""}${place.name}`;
        made.textContent = isShort ? word : `${word} ${name}`;
        made.setAttribute("aria-label", `${word} ${name}`);
        made.addEventListener("click", () => take(place, joins));
        return made;
      };
      if (entries.length === 1 && !adding) {
        const name = document.createElement("span");
        name.textContent = place.name;
        row.append(name, button("Count", false, true), button("Compare", true, true));
      } else row.append(button(isAdding ? "Add" : "Count", isAdding, false));
      box.append(row);
    }
    pickTip.setDOMContent(box).setLngLat(at).addTo(map);
  };

  /** Offer the state and country at a spot on the screen. */
  const offerAt = async ({ x, y }: { x: number; y: number }) => {
    const mine = ++tapped;
    const at = map.unproject([x, y]).toArray() as Point;
    if (nearUS([at[0], at[1], at[0], at[1]])) void loadPlace("US").catch(() => {}); // Likely needed next.
    try {
      const places = await placesAt(at, (TAP_REACH * 360) / (512 * 2 ** map.getZoom()));
      if (mine !== tapped) return; // They tapped somewhere else.
      // From far away, people mean the country.
      const wide = (Math.sqrt(places[0]?.km2 ?? 0) / (40_075 * Math.cos((at[1] * Math.PI) / 180))) * 512 * 2 ** map.getZoom();
      offer(at, map.getZoom() < STATE_ZOOM || wide < STATE_WIDTH ? places.reverse() : places);
    } catch (error) {
      console.error(error); // They can still draw.
    }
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

  /** What moves: a country leaves its smaller islands behind. */
  const bodyOf = ({ outline, place }: Entry) => place?.main ?? outline;

  /** An area somewhere else, or nothing if it doesn't fit there: too near a pole, or too wide. */
  const moveArea = (entry: Entry, to: Point): Target | undefined => {
    entry.origin ??= {
      outline: toOutline(addPoints(bodyOf(entry).flatMap(([lng, lat]) => toGrid(lng, lat)))),
      middle: entry.middle,
    };
    const { shape, origin } = entry;
    const sized = isSized(shape) && withCenter(shape, to);
    const outline = sized ? outlineOf(sized) : moveOutline(origin.outline, origin.middle, to);
    const ring = outline?.flatMap(([lng, lat]) => toGrid(lng, lat));
    return outline && ring && !isWiderThanWorld(ring) ? { shape: sized || { ring }, outline, middle: to } : undefined;
  };

  /** Count `entry` where it was moved to. It takes the place of `old`, or joins the others. */
  const settle = (entry: Entry, to: Target, old?: Entry) => {
    if (isSized(to.shape)) {
      const shape = tidySized(to.shape);
      return accept(shape, outlineOf(shape)!, old, { middle: centerOf(shape) });
    }
    if (!("ring" in to.shape)) return;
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
    const [left, top, right, bottom] = boxOf(bodyOf(entry));
    const taken = entries.map((other) => boxOf(bodyOf(other)));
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
      moving = drawMoving(map, areaColor(entry.slot));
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
      const place = "place" in shape ? getPlace(shape.place) : undefined;
      return { shape, outline, place, middle: handleSpot(shape, outline), slot, name: names[slot] };
    });
    return entries;
  };

  /** Show an example. Its numbers come with the page, so it needs no population data. */
  const openExample = ({ link, line }: Example) => {
    for (const [i, entry] of place(readLink(link)!).entries()) {
      entry.found = toFound(COUNTED[link]![i]!, entry.outline);
      if (line) entry.found!.comparison = line;
      void addDots(entry);
    }
    linkVersion = undefined;
    drawAreas();
    render();
    shareButton.focus(); // The button that was pressed is gone.
    bringIntoView(entries.map(frameFor), true, true);
  };
  ideasButton.addEventListener("click", () => {
    introOpen = !introOpen;
    render();
  });
  // Touching the map puts the introduction out of the way.
  map.getCanvas().addEventListener("pointerdown", () => {
    preparePlaces(); // This may be a tap.
    if (!introOpen || entries.length || drawing) return;
    closeIntro();
    render("");
  });
  for (const example of EXAMPLES) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = example.label;
    button.addEventListener("click", () => openExample(example));
    button.hidden = exampleList.childElementCount >= FIRST_EXAMPLES;
    exampleList.append(button);
  }
  const moreExamples = document.createElement("button");
  moreExamples.type = "button";
  moreExamples.textContent = "More…";
  moreExamples.addEventListener("click", () => {
    const next = exampleList.children[FIRST_EXAMPLES] as HTMLButtonElement;
    for (const button of exampleList.querySelectorAll("button")) button.hidden = false;
    moreExamples.remove();
    next.focus();
  });
  exampleList.append(moreExamples);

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
    if (!framesOf(link.shapes)) {
      const { hash } = location;
      reset();
      setLink(hash); // So that reloading the page tries again.
      show({ title: "That link didn't load", brief: "Check your connection and reload the page." });
      return;
    }
    const opened = place(link);
    linkVersion = link.version;
    drawAreas();
    void Promise.all(opened.map(count)).then(() => {
      if (!drawing && entries === opened) bringIntoView(entries.map(frameFor), false);
    });
  };

  /** Get ready for a drawing, and return its color. */
  const startDrawing = (tool: Tool, title: string, brief: string): string => {
    stopDrawing?.();
    closeDot();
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
    const view = map.getBounds();
    prepare([view.getWest(), view.getSouth(), view.getEast(), view.getNorth()]);
    return areaColor(adding ? freeSlot() : 0);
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
    let slowed: ReturnType<typeof setTimeout> | undefined;
    const { center, remove } = drawSized(map, color, grow, {
      change(shape) {
        // Once the finger slows down, this is likely the size that will be counted.
        clearTimeout(slowed);
        slowed = setTimeout(() => {
          const outline = outlineOf(shape);
          if (outline && drawing === tool) loadTiles(outline, true);
        }, SLOW);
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
    const center = drawnCenter?.() ?? (chosen && isSized(chosen.shape) && centerOf(chosen.shape));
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

  const nameSwitch = () => (switchUnitButton.textContent = `Switch to square ${areaUnit === "miles" ? "km" : "miles"}`);
  nameSwitch();
  switchUnitButton.addEventListener("click", () => {
    areaUnit = areaUnit === "miles" ? "km" : "miles";
    try {
      localStorage.setItem(AREA_UNIT, areaUnit);
    } catch {
      // Then it lasts until the page is closed.
    }
    nameSwitch();
    render(entries.map(sizeInWords).join(", "));
    showDetails(true);
    switchUnitButton.focus();
  });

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

  /** An area in one line, for sharing several. */
  const lineFor = (entry: Entry) => `${nameOf(entry)}: ${entry.found!.title}, ${sizeInWords(entry)}`;

  shareButton.addEventListener("click", async () => {
    const url = location.href;
    const { comparison } = entries[0]!.found!;
    const title = titleOf(entries[0]!);
    const live = title === "1 person" ? "lives" : "live";
    const text =
      entries.length > 1
        ? entries.map((entry) => `${lineFor(entry)}.`)
        : [!entries[0]!.place && / (person|people)$/.test(title) ? `${title} ${live} in this area.` : `${title}.`, comparison, `It covers ${sizeInWords(entries[0]!)}.`];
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

  pictureButton.addEventListener("click", async () => {
    pictureButton.disabled = true;
    closeDot();
    status.textContent = shared.textContent = "Making the picture…";
    let said = "";
    try {
      const several = entries.length > 1;
      const { comparison } = entries[0]!.found!;
      const blob = await makePicture(map.getStyle(), edges(entries.flatMap(frameFor)), {
        dark: isDark(),
        title: several ? headline.textContent! : titleOf(entries[0]!),
        lines: several ? entries.map(lineFor) : comparison ? [comparison] : [],
        small: several ? undefined : sizeInWords(entries[0]!),
        credit: `Map: ${isBackup ? "Natural Earth" : "OpenFreeMap © OpenMapTiles, data from OpenStreetMap"}. People: ${[
          entries.some(({ found }) => found!.lines.some((line) => line.includes("2020 Census"))) && "2020 Census",
          entries.some(({ found }) => found!.isEstimate) && "GHS-POP, European Commission, CC BY 4.0",
        ]
          .filter(Boolean)
          .join(" and ")}`,
      });
      const file = new File([blob], "drawpopmap.png", { type: blob.type });
      let isShared = false;
      if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
        isShared = await navigator.share({ files: [file] }).then(
          () => true,
          (error: Error) => {
            // The browser stops allowing it a few seconds after the tap, so save the picture then.
            if (error.name === "NotAllowedError") return false;
            throw error;
          },
        );
      }
      if (!isShared) {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(file);
        link.download = file.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
        said = "Picture saved";
      }
    } catch (error) {
      if ((error as Error).name !== "AbortError") { // They closed the menu.
        console.error(error);
        said = "The picture didn't work. Try again.";
      }
    }
    pictureButton.disabled = false;
    status.textContent = shared.textContent = said;
  });

  // A link opened in a tab that already has the map. Changes made by setLink don't come here.
  addEventListener("hashchange", async () => {
    if (!styleLoaded) return;
    const { hash } = location;
    const link = readLink(hash);
    await loadShapes(link?.shapes ?? []);
    if (location.hash !== hash) return; // It changed again.
    reset();
    setLink(hash);
    const corners = link && framesOf(link.shapes);
    if (corners) map.jumpTo(map.cameraForBounds(edges(corners), { padding: firstPadding(), maxZoom: 17 })!);
    openLink(link);
  });

  searchBox(({ view, place }) => {
    if (introOpen) {
      closeIntro();
      render();
    }
    const box =
      "box" in view ? view.box : edges(circleOutline({ center: view.center, radius: view.km, unit: "km" }) ?? [view.center]);
    map.fitBounds(box, { padding: firstPadding(), maxZoom: 14 });
    if (place) void loadPlace(place).then((found) => found && offer(middle(found.main), [found]), () => {});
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
    map.addSource("dots", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    const zooms = Array.from({ length: 23 }, (_, zoom) => zoom);
    map.addLayer(
      {
        id: "dots",
        type: "circle",
        source: "dots",
        paint: {
          "circle-color": ["get", "color"],
          "circle-opacity": 0.6,
          // Dots grow with the map, but the smallest stay visible and none hides a whole town.
          "circle-radius": [
            "interpolate",
            ["exponential", 2],
            ["zoom"],
            ...zooms.flatMap((zoom) => [zoom, ["min", DOT_RADIUS[1], ["max", DOT_RADIUS[0], ["*", ["get", "radius"], 2 ** zoom]]]]),
          ] as unknown as ExpressionSpecification,
        },
      },
      map.getStyle().layers.find(({ type }) => type === "symbol")?.id, // Under the names of places.
    );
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
      paint: { "line-color": ["get", "color"], "line-width": ["get", "width"] },
    });
    map.addSource("square", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "square",
      type: "line",
      source: "square",
      paint: { "line-color": ["get", "color"], "line-width": 1.5 },
    });
    map.on("click", ({ point }) => {
      closeDot();
      const dot = dotAt(point);
      if (dot) openDot(dot);
      else void offerAt(point);
    });
    map.on("mousemove", ({ point }) => {
      map.getCanvas().style.cursor = dotAt(point) ? "pointer" : "";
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
      paint: { "text-color": ["get", "color"], "text-halo-color": haloColor(), "text-halo-width": 2 },
    });
    if (location.hash.length > 1) openLink(readLink(location.hash));
    else render("");
  });
}
