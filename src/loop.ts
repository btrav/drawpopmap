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
  const at = (i: number) => [r[(i % n) * 2]!, r[(i % n) * 2 + 1]!] as const;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = at(i);
    const [bx, by] = at(i + 1);
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // Neighbours share a corner.
      const [cx, cy] = at(j);
      const [dx, dy] = at(j + 1);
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
