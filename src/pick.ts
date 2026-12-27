/**
 * States and countries that can be tapped. Their borders and counts were worked out ahead of time,
 * by pipeline/pick.py, which also says what is in the files.
 */
import type { Point } from "./circle";
import { signedArea } from "./count/area";
import { unzip } from "./count/bytes";
import { toOutline } from "./count/count";
import type { Counts } from "./result";

export interface Place {
  /** A country's two letters, "US-" and a state's, or three letters for a few places without a code. */
  id: string;
  name: string;
  counts: Counts;
  km2: number;
  /** The corners of the box to look at. Far islands can be outside it. */
  frame: Point[];
  /** Its parts, each an outer line and its holes. */
  parts: Point[][][];
  /** All the lines as a single one, joined by paths that go there and back, so they add nothing. */
  outline: Point[];
  /** Its biggest part, without the holes. */
  main: Point[];
}

export interface PlaceFile {
  version: string;
  step: number;
  counts: number[];
  x: number[];
  y: number[];
  places: {
    id: string;
    name: string;
    people: number;
    later?: number;
    km2: number;
    view: [west: number, south: number, east: number, north: number];
    shape: number[][][];
  }[];
}

export interface PlaceIndex {
  /** How many degrees wide a cell is. */
  cell: number;
  sets: string[][];
  runs: number[];
}

/** The file that a place is in. States are in their country's. */
const fileOf = (id: string) => (id === "PR" ? "US" : id.split("-")[0]!);

/** Whether one place is in the other, or they are the same. */
export const isWithin = (a: string, b: string) => a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`);

/** Put a file's lines together into places. */
export function readPlaces({ version, step, counts, x, y, places }: PlaceFile): Place[] {
  const lines: number[][] = [];
  let [atX, atY, next] = [0, 0, 0];
  for (const count of counts) {
    const line: number[] = [];
    for (const end = next + count; next < end; next++) line.push((atX += x[next]! * step), (atY += y[next]! * step));
    lines.push(line);
  }
  const backwards = (line: number[]) => line.map((_, i) => line[line.length - 2 - i + 2 * (i % 2)]!);
  return places.map(({ id, name, people, later, km2, view, shape }) => {
    const rings = shape.map((part) =>
      // Lines share their end points, so leave the last one out.
      part.map((numbers, i) => {
        const ring = numbers.flatMap((n) => (n < 0 ? backwards(lines[~n]!) : lines[n]!).slice(0, -2));
        return signedArea(ring) < 0 === i > 0 ? ring : backwards(ring); // Holes go the other way around.
      }),
    );
    // Some countries are stored past the 180° line. Bring them back if most of what to look at is before it.
    const [west, south, east, north] = view;
    const turn = 360 * Math.floor(((west + east) / 2 + 180) / 360);
    const place = (ring: number[]) => toOutline(ring).map(([lng, lat]): Point => [lng - turn, lat]);
    const parts = rings.map((part) => part.map(place));
    const main = rings.reduce((most, [ring], i) => (Math.abs(signedArea(ring!)) > Math.abs(signedArea(rings[most]![0]!)) ? i : most), 0);
    const all = parts.flat();
    const start = all[0]![0]!;
    const total = { population: people, low: people, high: people, later: later ?? 0, tilesLoaded: 0, tilesApproximated: 0 };
    return {
      id,
      name,
      km2,
      parts,
      main: parts[main]![0]!,
      outline: all.flatMap((ring, i) => (i ? [...ring, ring[0]!, start] : [...ring, start])),
      frame: [[west - turn, south], [east - turn, south], [east - turn, north], [west - turn, north]],
      counts:
        later === undefined
          ? { us: { ...total, population: 0, low: 0, high: 0 }, world: people, versions: [undefined, version] }
          : { us: total, world: 0, versions: [version, undefined] },
    };
  });
}

function isInside([x, y]: Point, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [[x1, y1], [x2, y2]] = [ring[j]!, ring[i]!];
    if (y1 > y !== y2 > y && x < x1 + ((y - y1) / (y2 - y1)) * (x2 - x1)) inside = !inside;
  }
  return inside;
}

/** Whether a spot is in a place, on any turn of the globe. */
export function holds({ outline }: Place, [lng, lat]: Point): boolean {
  const near = lng - 360 * Math.floor((lng + 180) / 360);
  return [near, near - 360, near + 360].some((x) => isInside([x, lat], outline));
}

/** The countries in or near a cell of the index. */
export function nearbyFiles({ cell, sets, runs }: PlaceIndex, [lng, lat]: Point): string[] {
  const across = 360 / cell;
  const column = Math.floor((lng - 360 * Math.floor((lng + 180) / 360) + 180) / cell);
  let left = Math.floor((90 - lat) / cell) * across + Math.min(across - 1, column);
  for (let i = 0; i < runs.length; i += 2) {
    left -= runs[i + 1]!;
    if (left < 0) return sets[runs[i]!]!;
  }
  return [];
}

async function load<T>(name: string): Promise<T> {
  const response = await fetch(`${import.meta.env.BASE_URL}places/${name}.bin`);
  if (!response.ok) throw new Error(`The borders of ${name} didn't load: ${response.status}`);
  return JSON.parse(new TextDecoder().decode(await unzip(new Uint8Array(await response.arrayBuffer()), name))) as T;
}

/** Runs something once for each name, and again after a failure. */
function once<T>(get: (name: string) => Promise<T>): (name: string) => Promise<T> {
  const kept = new Map<string, Promise<T>>();
  return (name) => {
    let found = kept.get(name);
    if (!found) {
      found = get(name);
      kept.set(name, found);
      found.catch(() => kept.delete(name));
    }
    return found;
  };
}

const loaded = new Map<string, Place>();
const loadIndex = once((name) => load<PlaceIndex>(name));
const loadFile = once(async (name) => {
  const places = readPlaces(await load<PlaceFile>(name));
  for (const place of places) loaded.set(place.id, place);
  return places;
});

/** A place that has been loaded. */
export const getPlace = (id: string) => loaded.get(id);

/** Load a place, or nothing if there is none with that code. */
export async function loadPlace(id: string): Promise<Place | undefined> {
  await loadFile(fileOf(id));
  return getPlace(id);
}

/** Load every place that a link's shapes need. A failure shows later, as a shape without an outline. */
export const loadShapes = (shapes: object[]) =>
  Promise.allSettled(shapes.map((shape) => ("place" in shape ? loadPlace(shape.place as string) : undefined)));

/** Load the list of what is where, ahead of a tap. */
export const preparePlaces = () => void loadIndex("index").catch(() => {});

/** How far a spot is from a place's lines, in degrees of longitude there. */
export function distanceTo({ parts }: Place, [lng, lat]: Point): number {
  const tall = 1 / Math.cos((lat * Math.PI) / 180); // This map stretches north to south as much as east to west.
  let least = Infinity;
  for (const ring of parts.flat()) {
    const x = lng + 360 * Math.round((ring[0]![0] - lng) / 360);
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = [ring[j]![0] - x, (ring[j]![1] - lat) * tall];
      const [dx, dy] = [ring[i]![0] - x - ax, (ring[i]![1] - lat) * tall - ay];
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      least = Math.min(least, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return least;
}

/** Look no further than this many degrees for the nearest place, or a tap on the world map would load a lot. */
const FARTHEST = 1;

/**
 * The places at a spot, smallest first: a state and its country, or a country. If there are none, those
 * nearest to it within `reach` degrees of longitude, because islands can be smaller than a finger.
 */
export async function placesAt(spot: Point, reach: number): Promise<Place[]> {
  const index = await loadIndex("index");
  const load = async (points: Point[]) => {
    const names = new Set(points.flatMap((point) => nearbyFiles(index, point)));
    return (await Promise.all([...names].map(loadFile))).flat();
  };
  // Simple borders can overlap a little. Go by the smallest place, whose own border is the most exact.
  const inside = (await load([spot])).filter((place) => holds(place, spot)).sort((a, b) => a.km2 - b.km2);
  if (inside.length) return inside.filter(({ id }) => isWithin(id, inside[0]!.id));

  const far = Math.min(reach, FARTHEST);
  const steps = [-1, -0.5, 0, 0.5, 1].map((share) => share * far);
  const near = (await load(steps.flatMap((x) => steps.map((y): Point => [spot[0] + x, spot[1] + y]))))
    .map((place) => ({ place, away: distanceTo(place, spot) }))
    .filter(({ away }) => away <= far)
    .sort((a, b) => a.away - b.away || a.place.km2 - b.place.km2);
  return near.map(({ place }) => place).filter(({ id }) => isWithin(id, near[0]!.place.id));
}
