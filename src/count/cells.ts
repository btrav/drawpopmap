import { GRID_SIZE } from "./count";

/**
 * Squares of the world population grid that fall in one tile.
 *
 * The grid is on the Mollweide projection: rows follow lines of latitude, and every square
 * covers the same area. On this map a square turns into a shape with a level top and bottom
 * and slanted sides.
 */
export interface Cells {
  people: Float64Array;
  /**
   * Corners in grid units from the tile's top left, 8 numbers a square: along the top from
   * west to east, then back along the bottom. A square belongs to the tile its middle is in, and
   * is trimmed to that tile, so tiles never overlap and all its people stay inside.
   */
  corners: Float64Array;
}

const CELL = 100; // Meters.
const WEST = -18_041_000;
const NORTH = 9_000_000;
const RADIUS = 6_378_137;
const UNIT = 10; // People are stored in tenths.

/** Where a line between rows is on this map: how far down, and what turns meters into units across. */
function rowLine(row: number): { y: number; scale: number } {
  const sin = (NORTH - row * CELL) / (Math.SQRT2 * RADIUS);
  const theta = Math.asin(sin);
  const sinLat = (2 * theta + Math.sin(2 * theta)) / Math.PI;
  return {
    y: (0.5 - Math.atanh(sinLat) / (2 * Math.PI)) * GRID_SIZE,
    scale: GRID_SIZE / (4 * Math.SQRT2 * RADIUS * Math.sqrt(1 - sin * sin)),
  };
}

/** Read a tile written by pipeline/world.py, whose encode_tiles describes the layout. */
export function readCells(data: ArrayBuffer | Uint8Array, x: number, y: number, zoom: number): Cells {
  const bytes = new Uint8Array(data);
  let at = 0;
  const next = () => {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const byte = bytes[at++];
      if (byte === undefined || scale > 2 ** 42) throw new Error("A population tile is damaged");
      value += (byte & 127) * scale;
      if (byte < 128) return value;
    }
  };
  const top = next();
  const left = next();
  const width = next();
  const n = next();
  if (n > bytes.length || width === 0) throw new Error("A population tile is damaged");
  const places = new Float64Array(n);
  let place = 0;
  for (let i = 0; i < n; i++) places[i] = place += next();
  const people = new Float64Array(n);
  for (let i = 0; i < n; i++) people[i] = next() / UNIT;
  if (at !== bytes.length) throw new Error("A population tile is damaged");

  const size = GRID_SIZE / 2 ** zoom;
  const trim = (value: number) => Math.max(0, Math.min(size, value));
  const corners = new Float64Array(n * 8);
  let row = -1;
  let above = rowLine(0);
  let below = above;
  for (let i = 0; i < n; i++) {
    const down = Math.floor(places[i]! / width);
    if (down !== row) {
      above = down === row + 1 && row >= 0 ? below : rowLine(top + down);
      below = rowLine(top + down + 1);
      row = down;
    }
    const west = WEST + (left + (places[i]! % width)) * CELL;
    const across = (meters: number, scale: number) => trim(GRID_SIZE / 2 + meters * scale - x * size);
    const upper = trim(above.y - y * size);
    const lower = trim(below.y - y * size);
    corners.set(
      [
        across(west, above.scale),
        upper,
        across(west + CELL, above.scale),
        upper,
        across(west + CELL, below.scale),
        lower,
        across(west, below.scale),
        lower,
      ],
      i * 8,
    );
  }
  return { people, corners };
}
