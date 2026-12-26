import { LngLat, type Map } from "maplibre-gl";
import { METERS, roundRadius, type Point, type Unit } from "./circle";
import { centerOf, outlineOf, type Sized } from "./shape";

/** How wide the line is, both while it is drawn and once it is part of the map. */
export const LINE_WIDTH = 3;

/** A finger or mouse has to move this far, in pixels, to be dragging and not just tapping. */
const DRAG = 8;

interface Handlers {
  start(point: Point): void;
  /**
   * Gets the distance in pixels from the last point used, and whether Shift is down. Returns
   * whether this point was used.
   */
  move(point: Point, pixels: number, shift: boolean): boolean;
  end(): void;
  cancel(): void;
}

/**
 * Put a canvas over the map, because redrawing the whole map for every movement is far too
 * slow on phones. `paint` draws everything afresh, and also runs when the map moves.
 * It lets drags through to the map unless its class says otherwise.
 */
function openCanvas(map: Map, color: string, className: string, paint: (pen: CanvasRenderingContext2D) => void) {
  const overlay = document.createElement("div");
  overlay.className = className;
  const canvas = document.createElement("canvas");
  const pen = canvas.getContext("2d")!;
  overlay.append(canvas);
  map.getContainer().append(overlay);
  /** Start the canvas afresh. The map says it moved when it is resized too. */
  const redraw = () => {
    // The canvas needs as many dots as the screen has, or the line looks blurry.
    const scale = window.devicePixelRatio;
    canvas.width = Math.round(overlay.clientWidth * scale); // Setting the size also clears it.
    canvas.height = Math.round(overlay.clientHeight * scale);
    pen.scale(scale, scale);
    pen.strokeStyle = pen.fillStyle = color;
    pen.lineWidth = LINE_WIDTH;
    pen.lineCap = "round";
    pen.lineJoin = "round";
    paint(pen);
  };
  map.on("move", redraw);
  const remove = () => {
    map.off("move", redraw);
    overlay.remove();
  };
  return { overlay, pen, redraw, remove };
}

/** Show an outline above the map while it is moved. Returns ways to change it and to take it away. */
export function drawMoving(map: Map, color: string): { show(outline: Point[]): void; remove(): void } {
  let outline: Point[] = [];
  const { redraw, remove } = openCanvas(map, color, "draw-overlay finished", (pen) => {
    trace(map, pen, outline, true);
    pen.globalAlpha = 0.15;
    pen.fill();
    pen.globalAlpha = 1;
  });
  return { show: (next) => ((outline = next), redraw()), remove };
}

/**
 * Put a see-through sheet over the map that takes every drag, so drawing never moves the
 * map. Works with mouse, finger or pen.
 *
 * Two fingers still move and zoom the map, as does a mouse wheel, so that people can find their
 * place without leaving drawing mode.
 */
function openOverlay(map: Map, color: string, paint: (pen: CanvasRenderingContext2D) => void, on: Handlers) {
  const { overlay, pen, redraw, remove } = openCanvas(map, color, "draw-overlay", paint);
  let pointer: number | undefined;
  let last = { x: 0, y: 0 };
  const fingers = new globalThis.Map<number, { x: number; y: number }>();
  let moving = false; // Two fingers are down, or were and one still is.

  /** The spot between two fingers, and how far apart they are. */
  const grip = () => {
    const [a, b] = [...fingers.values()] as [{ x: number; y: number }, { x: number; y: number }];
    const box = overlay.getBoundingClientRect();
    return {
      x: (a.x + b.x) / 2 - box.left,
      y: (a.y + b.y) / 2 - box.top,
      apart: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    };
  };
  const zoomBy = (change: number, x: number, y: number) =>
    map.zoomTo(map.getZoom() + change, { around: map.unproject([x, y]), duration: 0 });

  const pointAt = (event: PointerEvent): Point => {
    const box = overlay.getBoundingClientRect();
    const { lng, lat } = map.unproject([event.clientX - box.left, event.clientY - box.top]);
    return [lng, lat];
  };

  overlay.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch") {
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (fingers.size === 2 && !moving) {
        moving = true;
        if (pointer !== undefined) on.cancel();
        pointer = undefined;
      }
      if (moving) return;
    }
    if (pointer !== undefined || event.button !== 0) return;
    pointer = event.pointerId;
    overlay.setPointerCapture(pointer);
    last = { x: event.clientX, y: event.clientY };
    on.start(pointAt(event));
  });
  overlay.addEventListener("pointermove", (event) => {
    if (fingers.has(event.pointerId)) {
      const before = moving && fingers.size === 2 ? grip() : undefined;
      fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (before) {
        const now = grip();
        map.panBy([before.x - now.x, before.y - now.y], { duration: 0 });
        zoomBy(Math.log2(now.apart / before.apart), now.x, now.y);
      }
    }
    if (event.pointerId !== pointer) return;
    const pixels = Math.hypot(event.clientX - last.x, event.clientY - last.y);
    if (on.move(pointAt(event), pixels, event.shiftKey)) last = { x: event.clientX, y: event.clientY };
  });
  const lift = (event: PointerEvent) => {
    fingers.delete(event.pointerId);
    if (!fingers.size) moving = false;
  };
  overlay.addEventListener("pointerup", (event) => {
    lift(event);
    if (event.pointerId !== pointer) return;
    pointer = undefined;
    on.end();
  });
  overlay.addEventListener("pointercancel", (event) => {
    lift(event);
    if (event.pointerId !== pointer) return;
    pointer = undefined;
    on.cancel();
  });
  overlay.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (pointer !== undefined) return;
    const box = overlay.getBoundingClientRect();
    const pixels = event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY;
    zoomBy(-pixels / (event.ctrlKey ? 100 : 450), event.clientX - box.left, event.clientY - box.top);
  }, { passive: false });
  return {
    pen,
    redraw,
    /** Let the map be dragged again, but keep showing what was drawn. */
    release: () => overlay.classList.add("finished"),
    remove,
  };
}

function trace(map: Map, pen: CanvasRenderingContext2D, points: Point[], closed = false): void {
  pen.beginPath();
  for (const point of points) {
    const { x, y } = map.project(point);
    pen.lineTo(x, y);
  }
  if (closed) pen.closePath();
  pen.stroke();
}

/**
 * Let the person draw a freehand line on the map by dragging, until `done` accepts one. Then the
 * line stays on screen until the returned function is called, so that the caller can put the
 * finished shape on the map first.
 */
export function drawLine(
  map: Map,
  color: string,
  on: { change(line: Point[]): void; cancel(): void; done(line: Point[]): boolean },
): () => void {
  let line: Point[] = [];
  const overlay = openOverlay(map, color, (pen) => line.length > 1 && trace(map, pen, line), {
    start(point) {
      line = [point];
    },
    move(point, pixels) {
      if (pixels < 3) return false;
      line.push(point);
      trace(map, overlay.pen, line.slice(-2));
      on.change(line);
      return true;
    },
    end() {
      if (on.done(line)) return overlay.release();
      line = [];
      overlay.redraw();
    },
    cancel() {
      line = [];
      overlay.redraw();
      on.cancel();
    },
  });
  overlay.redraw();
  return overlay.remove;
}

/**
 * Let the person drag out a shape with a size, or tap to say where its center goes. `grow` gives
 * the shape for a drag, or nothing while it is too small. A cross marks the center, starting in the
 * middle of the map. Works like `drawLine`, and `center` tells where the cross is, for a size that
 * is typed.
 */
export function drawSized(
  map: Map,
  color: string,
  grow: (from: Point, to: Point, evenly: boolean) => Sized | undefined,
  on: { change(shape: Sized): void; tap(): void; done(shape: Sized): void },
): { center: () => Point; remove: () => void } {
  let chosen: Point | undefined;
  let chosenBefore: Point | undefined;
  let shape: Sized | undefined;
  const center = (): Point => (shape && centerOf(shape)) ?? chosen ?? (map.getCenter().toArray() as Point);

  const paint = (pen: CanvasRenderingContext2D) => {
    const { x, y } = map.project(center());
    pen.beginPath();
    for (const [dx, dy] of [[8, 0], [0, 8]] as const) {
      pen.moveTo(x - dx, y - dy);
      pen.lineTo(x + dx, y + dy);
    }
    pen.stroke();
    const outline = shape && outlineOf(shape);
    if (outline) trace(map, pen, outline, true);
  };
  const overlay = openOverlay(map, color, paint, {
    start(point) {
      chosenBefore = chosen;
      chosen = point;
      shape = undefined;
      overlay.redraw();
    },
    move(point, pixels, evenly) {
      const next = pixels < DRAG ? undefined : grow(chosen!, point, evenly);
      if (shape && !next) on.tap(); // Back to nothing, so take the size away.
      // If it doesn't fit on the map, leave it at its biggest.
      if (!next || outlineOf(next)) shape = next;
      overlay.redraw();
      if (shape) on.change(shape);
      return false; // So `pixels` stays the distance from the start.
    },
    end() {
      if (!shape) return on.tap();
      overlay.release();
      on.done(shape);
    },
    cancel() {
      shape = undefined;
      chosen = chosenBefore;
      overlay.redraw();
      on.tap();
    },
  });
  overlay.redraw();
  return { center, remove: overlay.remove };
}

/** Grow a circle from its center. */
export function growCircle(from: Point, to: Point, unit: Unit): Sized | undefined {
  const radius = roundRadius(new LngLat(...from).distanceTo(new LngLat(...to)) / METERS[unit]);
  return radius ? { circle: { center: from, radius, unit } } : undefined;
}
