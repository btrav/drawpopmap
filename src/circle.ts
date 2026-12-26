export type Point = [lng: number, lat: number];
export type Unit = "miles" | "km";
export interface Circle {
  center: Point;
  /** In the unit the person chose, so what they read is exactly what gets counted. */
  radius: number;
  unit: Unit;
}

/** The smallest radius there is, in either unit. Links are exact to about a meter. */
export const MIN_RADIUS = 0.01;

export const METERS: Record<Unit, number> = { miles: 1609.344, km: 1000 };

const CORNERS = 360;
// The Earth's size and flatness (WGS 84).
const A = 6378137;
const F = 1 / 298.257223563;
const B = A * (1 - F);
const RADIANS = Math.PI / 180;

/** Round a dragged radius to a number that is easy to read: 0.42, 7.3 or 128. */
export function roundRadius(radius: number): number {
  const digits = radius < 1 ? 2 : radius < 100 ? 1 : 0;
  return Number(radius.toFixed(digits));
}

/**
 * Points at the same ground distance all around a center, or nothing if the circle comes
 * too near a pole to show on this map.
 *
 * On the map a circle looks bigger and slightly egg-shaped far north, but the distance is
 * real. The Earth is a little flat, so a perfect ball would put the edge up to 0.5% off.
 * This is Vincenty's direct formula, good to under a millimeter.
 * Longitudes can pass 180 or -180, so that circles across that line stay in one piece.
 */
export function circleOutline({ center, radius, unit }: Circle): Point[] | undefined {
  const [lng, lat] = center;
  const distance = radius * METERS[unit];
  if (distance / B + Math.abs(lat) * RADIANS > 85 * RADIANS) return undefined;

  const tanU = (1 - F) * Math.tan(lat * RADIANS);
  const cosU = 1 / Math.hypot(1, tanU);
  const sinU = tanU * cosU;
  return Array.from({ length: CORNERS }, (_, i) => {
    const bearing = (i / CORNERS) * 2 * Math.PI;
    const sinB = Math.sin(bearing);
    const cosB = Math.cos(bearing);
    const sigma1 = Math.atan2(tanU, cosB);
    const sinAlpha = cosU * sinB;
    const cos2Alpha = 1 - sinAlpha ** 2;
    const u2 = (cos2Alpha * (A ** 2 - B ** 2)) / B ** 2;
    const a = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
    const b = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
    let sigma = distance / (B * a);
    let middle = 0;
    for (let turn = 0; turn < 8; turn++) {
      middle = Math.cos(2 * sigma1 + sigma);
      const sin = Math.sin(sigma);
      const inner =
        Math.cos(sigma) * (2 * middle ** 2 - 1) -
        (b / 6) * middle * (4 * sin ** 2 - 3) * (4 * middle ** 2 - 3);
      sigma = distance / (B * a) + b * sin * (middle + (b / 4) * inner);
    }
    const sin = Math.sin(sigma);
    const cos = Math.cos(sigma);
    const across = sinU * sin - cosU * cos * cosB;
    const newLat = Math.atan2(sinU * cos + cosU * sin * cosB, (1 - F) * Math.hypot(sinAlpha, across));
    const lambda = Math.atan2(sin * sinB, cosU * cos - sinU * sin * cosB);
    const c = (F / 16) * cos2Alpha * (4 + F * (4 - 3 * cos2Alpha));
    const turned =
      lambda -
      (1 - c) * F * sinAlpha * (sigma + c * sin * (middle + c * cos * (2 * middle ** 2 - 1)));
    return [lng + turned / RADIANS, newLat / RADIANS];
  });
}
