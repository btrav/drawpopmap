import { boxOutline, type Box } from "./box";
import { circleOutline, type Circle, type Point } from "./circle";
import { toOutline } from "./count/count";
import { getPlace } from "./pick";

/** A shape with a center and a size. */
export type Sized = { circle: Circle } | { box: Box };

/** A finished shape. Links hold exactly what was counted, so every device gets the same number. */
export type Shape = Sized | { ring: number[] } | { place: string };

/** A shape's outline, or nothing if it has a size that doesn't fit on the map there, or a place that isn't loaded. */
export function outlineOf(shape: Shape): Point[] | undefined {
  if ("ring" in shape) return toOutline(shape.ring);
  if ("place" in shape) return getPlace(shape.place)?.outline;
  return "circle" in shape ? circleOutline(shape.circle) : boxOutline(shape.box);
}

/** What to fit on the screen to show a shape: its outline, or a box for a place with far islands. */
export const frameOf = (shape: Shape) => ("place" in shape ? getPlace(shape.place)?.frame : outlineOf(shape));

export const isSized = (shape: Shape): shape is Sized => "circle" in shape || "box" in shape;

export const centerOf = (shape: Sized): Point => ("circle" in shape ? shape.circle : shape.box).center;

/** The same shape and size, somewhere else. */
export const withCenter = (shape: Sized, center: Point): Sized =>
  "circle" in shape ? { circle: { ...shape.circle, center } } : { box: { ...shape.box, center } };

/** The size in words, such as "7.3 km" or "3 × 5 miles". */
export function sizeOf(shape: Sized): string {
  const say = (size: number) => size.toLocaleString("en-US");
  if ("circle" in shape) return `${say(shape.circle.radius)} ${shape.circle.unit}`;
  const { width, height, unit } = shape.box;
  return `${say(width)} × ${say(height)} ${unit}`;
}
