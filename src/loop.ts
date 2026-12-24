import { signedArea, type Ring } from "./count/area";

/**
 * Hand-drawn loops often cross themselves, usually where the end overshoots the start.
 * Wherever that happens, keep the bigger of the two loops, until nothing crosses.
 */
export function largestLoop(ring: Ring): number[] {
  let loop = Array.from(ring);
  for (;;) {
    const parts = splitAtCrossing(loop);
    if (!parts) return loop;
    const [a, b] = parts;
    loop = Math.abs(signedArea(a)) >= Math.abs(signedArea(b)) ? a : b;
  }
}

function splitAtCrossing(r: number[]): [number[], number[]] | undefined {
  const n = r.length / 2;
  // Plain lists of numbers, ending with the first corner again, are much faster to go through.
  const x = Float64Array.from({ length: n + 1 }, (_, i) => r[(i % n) * 2]!);
  const y = Float64Array.from({ length: n + 1 }, (_, i) => r[(i % n) * 2 + 1]!);
  for (let i = 0; i < n; i++) {
    const ax = x[i]!;
    const ay = y[i]!;
    const bx = x[i + 1]!;
    const by = y[i + 1]!;
    const left = Math.min(ax, bx);
    const right = Math.max(ax, bx);
    const top = Math.min(ay, by);
    const bottom = Math.max(ay, by);
    for (let j = i + 2; j < n; j++) {
      // Most edges are nowhere near each other, so rule those out first.
      const cx = x[j]!;
      const dx = x[j + 1]!;
      if ((cx < left && dx < left) || (cx > right && dx > right)) continue;
      const cy = y[j]!;
      const dy = y[j + 1]!;
      if ((cy < top && dy < top) || (cy > bottom && dy > bottom)) continue;
      if (i === 0 && j === n - 1) continue; // Neighbours share a corner.
      const cross = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
      if (cross === 0) continue;
      const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / cross;
      const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / cross;
      if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
      const point = [ax + t * (bx - ax), ay + t * (by - ay)];
      return [
        [...point, ...r.slice((i + 1) * 2, (j + 1) * 2)],
        [...point, ...r.slice((j + 1) * 2), ...r.slice(0, (i + 1) * 2)],
      ];
    }
  }
  return undefined;
}
