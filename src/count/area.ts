/** Shapes are flat rings, [x0, y0, x1, y1, ...], without repeating the first corner. */
export type Ring = ArrayLike<number>;

export function signedArea(ring: Ring): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    sum += ring[j]! * ring[i + 1]! - ring[i]! * ring[j + 1]!;
  }
  return sum / 2;
}

export function contains(ring: Ring, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const yi = ring[i + 1]!;
    const yj = ring[j + 1]!;
    if (yi > y !== yj > y && x < ((ring[j]! - ring[i]!) * (y - yi)) / (yj - yi) + ring[i]!) {
      inside = !inside;
    }
  }
  return inside;
}

/** Cut a ring to a square. Overlapping edges along the border are harmless to area sums. */
export function clipToSquare(ring: Ring, x0: number, y0: number, size: number): number[] {
  let points = Array.from(ring);
  for (const [axis, limit, keepAbove] of [
    [0, x0, true],
    [0, x0 + size, false],
    [1, y0, true],
    [1, y0 + size, false],
  ] as const) {
    const out: number[] = [];
    for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
      const a = points[j + axis]! - limit;
      const b = points[i + axis]! - limit;
      const aIn = keepAbove ? a >= 0 : a <= 0;
      const bIn = keepAbove ? b >= 0 : b <= 0;
      if (aIn !== bIn) {
        const t = a / (a - b);
        const cut = [
          points[j]! + t * (points[i]! - points[j]!),
          points[j + 1]! + t * (points[i + 1]! - points[j + 1]!),
        ];
        cut[axis] = limit;
        out.push(cut[0]!, cut[1]!);
      }
      if (bIn) out.push(points[i]!, points[i + 1]!);
    }
    points = out;
  }
  return points;
}

/**
 * Signed area shared by two rings, positive when they turn the same way.
 *
 * Each edge stands for the area between itself and y = 0. Adding up what every pair of
 * edges has in common, with signs, gives the shared area without building its outline, so
 * touching corners and overlapping edges need no special cases. Needs y >= 0.
 */
export function sharedArea(a: Ring, b: Ring): number {
  let total = 0;
  for (let i = 0, h = a.length - 2; i < a.length; h = i, i += 2) {
    const ax0 = a[h]!;
    const ax1 = a[i]!;
    if (ax0 === ax1) continue;
    const slopeA = (a[i + 1]! - a[h + 1]!) / (ax1 - ax0);
    const minA = Math.min(ax0, ax1);
    const maxA = Math.max(ax0, ax1);
    for (let j = 0, k = b.length - 2; j < b.length; k = j, j += 2) {
      const bx0 = b[k]!;
      const bx1 = b[j]!;
      const left = Math.max(minA, Math.min(bx0, bx1));
      const right = Math.min(maxA, Math.max(bx0, bx1));
      if (left >= right) continue;
      const slopeB = (b[j + 1]! - b[k + 1]!) / (bx1 - bx0);
      const aLeft = a[h + 1]! + slopeA * (left - ax0);
      const aRight = a[h + 1]! + slopeA * (right - ax0);
      const bLeft = b[k + 1]! + slopeB * (left - bx0);
      const bRight = b[k + 1]! + slopeB * (right - bx0);
      const gapLeft = aLeft - bLeft;
      const gapRight = aRight - bRight;
      let area = ((Math.min(aLeft, bLeft) + Math.min(aRight, bRight)) * (right - left)) / 2;
      if (gapLeft * gapRight < 0) {
        // The edges cross: add the corner that the straight line above cuts off.
        const middle = left + ((right - left) * gapLeft) / (gapLeft - gapRight);
        const yMiddle = aLeft + slopeA * (middle - left);
        area =
          ((Math.min(aLeft, bLeft) + yMiddle) * (middle - left) +
            (yMiddle + Math.min(aRight, bRight)) * (right - middle)) /
          2;
      }
      total += ax0 < ax1 === bx0 < bx1 ? area : -area;
    }
  }
  return total;
}
