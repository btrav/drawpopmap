import { signedArea, type Ring } from "./area";

/** A census block, or the piece of one that is in a tile. */
export interface Block {
  /** The population of the whole block. */
  population: number;
  /** The block's population in July 2025, going by the growth of its city or county. 0 if there is no estimate. */
  later: number;
  /** The share of the block's land in this piece. 1 for a whole block. */
  share: number;
  /** Tells split blocks apart. Whole ones don't have it. */
  id: number | undefined;
  /** Outlines and holes, in grid units from the tile's top left. They go in opposite directions. */
  rings: Ring[];
  area: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const CELL = 2; // Grid units.
const SHARES = 65535;
const TURN = Math.PI / 32;

/** Every second bit of a number, starting with the lowest. */
function everySecondBit(bits: number): number {
  let value = 0;
  for (let i = 0; i < 11; i++) value |= ((bits >> (2 * i)) & 1) << i;
  return value;
}

/** Read a tile written by pipeline/outlines.py, which describes the layout. */
export function readBlocks(data: ArrayBuffer | Uint8Array): Block[] {
  const bytes = new Uint8Array(data);
  let at = 0;
  const byte = () => {
    const value = bytes[at++];
    if (value === undefined) throw new Error("A population tile is damaged");
    return value;
  };
  const next = () => {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const part = byte();
      value += (part & 127) * scale;
      if (part < 128) return value;
    }
  };
  const step = () => {
    const value = next();
    return value % 2 ? -(value + 1) / 2 : value / 2;
  };
  const list = (n: number, read: () => number) => {
    const values: number[] = [];
    for (let i = 0; i < n; i++) values.push(read()); // Stops by itself if n is damaged.
    return values;
  };

  const n = next();
  let place = 0;
  const places = list(n, () => (place += next()));
  const kinds = list(n, next);
  const splits = kinds.filter((kind) => kind % 2 === 1).length;
  const outlines = kinds.filter((kind) => kind % 4 >= 2).length;
  const shares = list(splits, () => byte() + byte() * 256);
  let id = 0;
  const ids = list(splits, () => (id += step()));
  const lengths = list(n - outlines, byte);
  const widths = list(n - outlines, byte);
  const turns = list(n - outlines, byte);
  const sizes: number[][] = [];
  for (let i = 0; i < outlines; i++) sizes.push(list(next(), next));
  const corners = sizes.flat().reduce((sum, size) => sum + size, 0);
  const across = list(corners, step);
  const down = list(corners, step);
  const rates = list(next(), next);
  const rateOf = rates.length > 1 ? list(n, next) : undefined;
  if (at !== bytes.length || rateOf?.some((rate) => rate >= rates.length)) throw new Error("A population tile is damaged");

  let split = 0;
  let rectangle = 0;
  let outline = 0;
  let corner = 0;
  return kinds.map((kind, i) => {
    let x = everySecondBit(places[i]!);
    let y = everySecondBit(places[i]! >> 1);
    let rings: Ring[];
    if (kind % 4 >= 2) {
      rings = sizes[outline++]!.map((size) => {
        const ring: number[] = [];
        for (const end = corner + size; corner < end; corner++) {
          x += across[corner]!;
          y += down[corner]!;
          ring.push((x + 0.5) * CELL - 0.5, (y + 0.5) * CELL - 0.5);
        }
        return ring;
      });
    } else {
      const length = 2 ** (lengths[rectangle]! / 8) / 2;
      const width = 2 ** (widths[rectangle]! / 8) / 2;
      const turn = turns[rectangle++]! * TURN;
      const [ax, ay] = [length * Math.cos(turn), length * Math.sin(turn)];
      const [bx, by] = [-width * Math.sin(turn), width * Math.cos(turn)];
      x = (x + 0.5) * CELL;
      y = (y + 0.5) * CELL;
      rings = [[x - ax - bx, y - ay - by, x + ax - bx, y + ay - by, x + ax + bx, y + ay + by, x - ax + bx, y - ay + by]];
    }
    const population = Math.floor(kind / 4);
    const block: Block = {
      population,
      later: (population * (rates[rateOf?.[i] ?? 0] ?? 0)) / 10_000,
      share: kind % 2 ? shares[split]! / SHARES : 1,
      id: kind % 2 ? ids[split++] : undefined,
      rings,
      area: 0,
      left: Infinity,
      top: Infinity,
      right: -Infinity,
      bottom: -Infinity,
    };
    for (const ring of rings) {
      block.area += signedArea(ring);
      for (let c = 0; c < ring.length; c += 2) {
        block.left = Math.min(block.left, ring[c]!);
        block.right = Math.max(block.right, ring[c]!);
        block.top = Math.min(block.top, ring[c + 1]!);
        block.bottom = Math.max(block.bottom, ring[c + 1]!);
      }
    }
    return block;
  });
}
