import { boxOutline, type Box } from "./box";
import { circleOutline, type Circle, type Point } from "./circle";
import { toOutline } from "./count/count";

/** A shape with a center and a size. */
export type Sized = { circle: Circle } | { box: Box };

/** A finished shape. Links hold exactly what was counted, so every device gets the same number. */
export type Shape = Sized | { ring: number[] };

/** A shape's outline, or nothing if it has a size that doesn't fit on the map there. */
export function outlineOf(shape: Shape): Point[] | undefined {
  if ("ring" in shape) return toOutline(shape.ring);
  return "circle" in shape ? circleOutline(shape.circle) : boxOutline(shape.box);
}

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
