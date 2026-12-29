/**
 * A simple map of our own, for when the background map service is down. pipeline/backup_map.py makes
 * the file, which is only downloaded when it is needed.
 */
import type { ExpressionSpecification, LayerSpecification, Map, StyleSpecification } from "maplibre-gl";
import { unzip } from "./count/bytes";

/** A line or ring: each corner as the steps east and north from the one before. */
type Line = number[];
type Name = [name: string, lng: number, lat: number, from: number, isCapital?: 1];
export interface BackupFile {
  step: number;
  land: Line[][];
  lakes: Line[][];
  borders: Line[];
  regionBorders: Line[];
  countries: Name[];
  regions: Name[];
  cities: Name[];
}

const CREDIT = "Showing a simpler map for now. Made with Natural Earth.";
/** How long the background map may take before we stop waiting, in milliseconds. */
const PATIENCE = 12_000;
/** This many errors in a row, with nothing loaded in between, mean that it is down. */
const MOST_ERRORS = 4;

/** Turn the file into a map style, in the colors of the usual one. */
export function backupStyle(file: BackupFile): StyleSpecification {
  const corners = (line: Line) => {
    let [x, y] = [0, 0];
    return Array.from({ length: line.length / 2 }, (_, i) => [(x += line[2 * i]!) * file.step, (y += line[2 * i + 1]!) * file.step]);
  };
  const source = (geometries: GeoJSON.Geometry[], attribution?: string) => ({
    type: "geojson" as const,
    data: {
      type: "FeatureCollection" as const,
      features: geometries.map((geometry) => ({ type: "Feature" as const, properties: {}, geometry })),
    },
    ...(attribution && { attribution }),
  });
  const areas = (shapes: Line[][]) => shapes.map((rings) => ({ type: "Polygon" as const, coordinates: rings.map(corners) }));
  const lines = (all: Line[]) => [{ type: "MultiLineString" as const, coordinates: all.map(corners) }];
  const names = (all: Name[]) => ({
    type: "geojson" as const,
    data: {
      type: "FeatureCollection" as const,
      features: all.map(([name, lng, lat, from, isCapital], order) => ({
        type: "Feature" as const,
        properties: { name, from, order, isCapital: !!isCapital },
        geometry: { type: "Point" as const, coordinates: [lng, lat] },
      })),
    },
  });
  const inTime: ExpressionSpecification = [">=", ["zoom"], ["get", "from"]];
  const label = (id: string, size: ExpressionSpecification, extra: object, color = "#000"): LayerSpecification => ({
    id: `label-${id}`,
    type: "symbol",
    source: id,
    filter: inTime,
    layout: { "text-field": ["get", "name"], "text-size": size, "text-max-width": 8, "symbol-sort-key": ["get", "order"], ...extra },
    paint: { "text-color": color, "text-halo-color": "#fff", "text-halo-width": 1, "text-halo-blur": 1 },
  });
  const byZoom = (...stops: number[]): ExpressionSpecification => ["interpolate", ["linear"], ["zoom"], ...stops] as unknown as ExpressionSpecification;

  return {
    version: 8,
    sources: {
      land: source(areas(file.land), CREDIT),
      lakes: source(areas(file.lakes)),
      borders: source(lines(file.borders)),
      "region-borders": source(lines(file.regionBorders)),
      countries: names(file.countries),
      regions: names(file.regions),
      cities: names(file.cities),
    },
    layers: [
      // The names that start with "water" matter: the dark theme goes by them.
      { id: "water", type: "background", paint: { "background-color": "rgb(194,200,202)" } },
      { id: "land", type: "fill", source: "land", paint: { "fill-color": "rgb(242,243,240)" } },
      { id: "water-lakes", type: "fill", source: "lakes", paint: { "fill-color": "rgb(194,200,202)" } },
      {
        id: "region-borders",
        type: "line",
        source: "region-borders",
        minzoom: 2,
        paint: { "line-color": "#a0a0a0", "line-width": byZoom(2, 0.5, 4, 1, 8, 1.25), "line-opacity": byZoom(2, 0, 3, 1) },
      },
      { id: "borders", type: "line", source: "borders", paint: { "line-color": "#7a7a7a", "line-width": byZoom(2, 0.75, 5, 1.75, 12, 3) } },
      { id: "city-dots", type: "circle", source: "cities", filter: inTime, paint: { "circle-color": "#444", "circle-radius": 2 } },
      label("regions", byZoom(3, 10, 8, 14), { "text-font": ["Noto Sans Italic"], "text-letter-spacing": 0.1 }, "#555"),
      label("cities", byZoom(3, 11, 8, 15), {
        "text-font": ["case", ["get", "isCapital"], ["literal", ["Noto Sans Bold"]], ["literal", ["Noto Sans Regular"]]],
        "text-variable-anchor": ["bottom", "top", "left", "right"],
        "text-radial-offset": 0.4,
      }),
      label("countries", byZoom(1, 11, 5, 17), { "text-font": ["Noto Sans Bold"] }),
    ],
  };
}

export async function loadBackup(url: string): Promise<StyleSpecification> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The backup map gave ${response.status}`);
  const bytes = await unzip(new Uint8Array(await response.arrayBuffer()), "The backup map");
  return backupStyle(JSON.parse(new TextDecoder().decode(bytes)) as BackupFile);
}

/** Put the layers that the page added to the old style on the new one: dots under the names, the rest on top. */
export function keepLayers(from: StyleSpecification | undefined, to: StyleSpecification, own: string[]): StyleSpecification {
  if (!from) return to;
  const mine = from.layers.filter((layer) => "source" in layer && own.includes(layer.source as string));
  const under = mine.filter(({ id }) => id === "dots");
  const names = to.layers.findIndex(({ type }) => type === "symbol");
  return {
    ...to,
    sources: { ...to.sources, ...Object.fromEntries(Object.entries(from.sources).filter(([id]) => own.includes(id))) },
    layers: [...to.layers.slice(0, names), ...under, ...to.layers.slice(names), ...mine.filter((layer) => !under.includes(layer))],
  };
}

/** Call `then` once if the background map doesn't load, or stops loading. `own` are the page's own sources. */
export function whenDown(map: Map, own: string[], then: () => void): void {
  let errors = 0;
  let hasStyle = false;
  let hasLoaded = false;
  let timer = 0;
  const stop = () => {
    clearTimeout(timer);
    map.off("error", onError);
    map.off("sourcedata", onData);
    document.removeEventListener("visibilitychange", wait);
  };
  const giveUp = () => {
    stop();
    then();
  };
  const onData = (event: { sourceId: string; tile?: unknown }) => {
    if (!event.tile || own.includes(event.sourceId)) return;
    hasLoaded = true;
    errors = 0;
    clearTimeout(timer);
  };
  const onError = (event: object) => {
    const { sourceId, tile } = event as { sourceId?: string; tile?: unknown };
    if (sourceId && own.includes(sourceId)) return;
    errors++;
    // Without its style, or the list of where its tiles are, there is nothing to wait for.
    const isLost = !hasStyle || (sourceId && !tile && !hasLoaded);
    if (isLost || errors >= MOST_ERRORS) giveUp();
  };
  /** Browsers don't draw a map in a tab that nobody is looking at, so only wait while someone is. */
  const wait = () => {
    clearTimeout(timer);
    if (!hasLoaded && !document.hidden) timer = window.setTimeout(giveUp, PATIENCE);
  };
  map.once("style.load", () => (hasStyle = true));
  map.on("error", onError);
  map.on("sourcedata", onData);
  document.addEventListener("visibilitychange", wait);
  wait();
}
