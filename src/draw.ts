import type { Map } from "maplibre-gl";

type Point = [lng: number, lat: number];

/**
 * Let the person draw one freehand line on the map by dragging. Works with mouse, finger
 * or pen. The overlay takes every drag while it is there, so drawing never moves the map.
 */
export function drawOnce(
  map: Map,
  onChange: (line: Point[]) => void,
  onDone: (line: Point[] | undefined) => void,
): () => void {
  const overlay = document.createElement("div");
  overlay.className = "draw-overlay";
  map.getContainer().append(overlay);
  let pointer: number | undefined;
  let line: Point[] = [];
  let last = { x: 0, y: 0 };

  const add = (event: PointerEvent) => {
    const box = overlay.getBoundingClientRect();
    const { lng, lat } = map.unproject([event.clientX - box.left, event.clientY - box.top]);
    line.push([lng, lat]);
    last = { x: event.clientX, y: event.clientY };
  };
  const stop = () => overlay.remove();

  overlay.addEventListener("pointerdown", (event) => {
    if (pointer !== undefined || event.button !== 0) return;
    pointer = event.pointerId;
    overlay.setPointerCapture(pointer);
    line = [];
    add(event);
  });
  overlay.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointer) return;
    if (Math.hypot(event.clientX - last.x, event.clientY - last.y) < 3) return;
    add(event);
    onChange(line);
  });
  overlay.addEventListener("pointerup", (event) => {
    if (event.pointerId !== pointer) return;
    stop();
    onDone(line);
  });
  overlay.addEventListener("pointercancel", (event) => {
    if (event.pointerId !== pointer) return;
    stop();
    onDone(undefined);
  });
  return stop;
}
