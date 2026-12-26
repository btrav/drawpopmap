import { readNumbers, unzip } from "./bytes";
import type { Grid } from "./count";

/**
 * Read a totals file: how many people live in each tile.
 *
 * It is gzip data. Inside, numbers are little-endian: the zoom, the number of tiles n, then n
 * steps from each tile key to the next, then n values of people x `unit`.
 */
export async function readTotals(zipped: Uint8Array<ArrayBuffer>, unit = 1000): Promise<Grid> {
  const bytes = await unzip(zipped, "The totals file");
  if (bytes.length < 8) throw new Error("The totals file is damaged: it is too short");
  const header = new DataView(bytes.buffer);
  const zoom = header.getUint32(0, true);
  const n = header.getUint32(4, true);
  if (zoom > 16 || bytes.length !== 8 + 8 * n) {
    throw new Error("The totals file is damaged: its size doesn't match its contents");
  }

  const steps = readNumbers(bytes, 8, n);
  const people = readNumbers(bytes, 8 + 4 * n, n);
  const keys = new Uint32Array(n);
  const thousandths = unit === 1000 ? new Uint32Array(n) : new Float64Array(n);
  let key = 0;
  for (let i = 0; i < n; i++) {
    const step = steps[i]!;
    key += step;
    if ((i > 0 && step === 0) || key >= 4 ** zoom) {
      throw new Error("The totals file is damaged: its tiles are out of order");
    }
    keys[i] = key;
    thousandths[i] = (people[i]! * 1000) / unit;
  }
  return { zoom, keys, thousandths };
}
