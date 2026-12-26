import { METERS, roundRadius, type Point, type Unit } from "./circle";

/** A square or rectangle with its sides running north and east, so it is one on this map too. */
export interface Box {
  center: Point;
  /** Along the middle, in the unit the person chose, so what they read is what gets counted. */
  width: number;
  height: number;
  unit: Unit;
}

const RADIANS = Math.PI / 180;
// The Earth's size and flatness (WGS 84).
const A = 6378137;
const E2 = 0.00669437999014;

/** Meters along the ground from the equator to a latitude in radians. */
const north = (lat: number) =>
  A *
  ((1 - E2 / 4 - (3 * E2 ** 2) / 64 - (5 * E2 ** 3) / 256) * lat -
    ((3 * E2) / 8 + (3 * E2 ** 2) / 32 + (45 * E2 ** 3) / 1024) * Math.sin(2 * lat) +
    ((15 * E2 ** 2) / 256 + (45 * E2 ** 3) / 1024) * Math.sin(4 * lat) -
    ((35 * E2 ** 3) / 3072) * Math.sin(6 * lat));

/** The latitude in degrees that is this many meters north of the equator. */
function latitudeAt(meters: number): number {
  let lat = meters / A;
  for (let i = 0; i < 6; i++) lat += (meters - north(lat)) / A;
  return lat / RADIANS;
}

/** Meters in a degree of longitude. */
const degreeAt = (lat: number) =>
  (RADIANS * A * Math.cos(lat * RADIANS)) / Math.sqrt(1 - E2 * Math.sin(lat * RADIANS) ** 2);

/** The four corners, or nothing if the box would come too near a pole or go around the world. */
export function boxOutline({ center: [lng, lat], width, height, unit }: Box): Point[] | undefined {
  const middle = north(lat * RADIANS);
  const half = (height * METERS[unit]) / 2;
  if (Math.abs(middle) + half > north(85 * RADIANS)) return undefined;
  const [bottom, top] = [latitudeAt(middle - half), latitudeAt(middle + half)];
  const side = (width * METERS[unit]) / 2 / degreeAt(lat);
  if (side >= 180) return undefined;
  return [[lng - side, top], [lng + side, top], [lng + side, bottom], [lng - side, bottom]];
}

/** Sides this close to each other, as a share of the longer one, become the same. */
const NEARLY = 0.06;

/**
 * The box between a corner and the opposite one, with sides that are easy to read. It turns into
 * a square if it nearly is one, or if `square` says so. Its first corner stays where it is.
 */
export function boxBetween(corner: Point, opposite: Point, unit: Unit, square = false): Box {
  const [start, end] = [north(corner[1] * RADIANS), north(opposite[1] * RADIANS)];
  let height = Math.abs(end - start) / METERS[unit];
  let width = (Math.abs(opposite[0] - corner[0]) * degreeAt(latitudeAt((start + end) / 2))) / METERS[unit];
  const longest = Math.max(width, height);
  if (square || Math.abs(width - height) < longest * NEARLY) width = height = longest;
  [width, height] = [roundRadius(width), roundRadius(height)];
  const lat = latitudeAt(start + (Math.sign(end - start) * height * METERS[unit]) / 2);
  const side = (width * METERS[unit]) / 2 / degreeAt(lat);
  return { center: [corner[0] + Math.sign(opposite[0] - corner[0]) * side, lat], width, height, unit };
}
