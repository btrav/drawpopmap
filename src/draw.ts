import type { Map } from "maplibre-gl";

type Point = [lng: number, lat: number];

/** How the line looks, both while it is drawn and once it is part of the map. */
export const LINE = { color: "#c2185b", width: 3 };

/**
 * Let the person draw one freehand line on the map by dragging. Works with mouse, finger
 * or pen. The overlay takes every drag while it is there, so drawing never moves the map.
 *
 * The line is drawn on a canvas above the map, because redrawing the whole map for every
 * movement is far too slow on phones. After `onDone` the canvas stays until the returned
 * function is called, so that the caller can put the finished shape on the map first.
 */
export function drawOnce(
  map: Map,
  onChange: (line: Point[]) => void,
  onDone: (line: Point[] | undefined) => void,
): () => void {
  const overlay = document.createElement("div");
  overlay.className = "draw-overlay";
  const canvas = document.createElement("canvas");
  const pen = canvas.getContext("2d")!;
  overlay.append(canvas);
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
  const stroke = (from: number) => {
    pen.beginPath();
    for (const point of line.slice(from)) {
      const { x, y } = map.project(point);
      pen.lineTo(x, y);
    }
    pen.stroke();
  };
  /** Start the canvas afresh. The map says it moved when it is resized too. */
  const redraw = () => {
    // The canvas needs as many dots as the screen has, or the line looks blurry.
    const scale = window.devicePixelRatio;
    canvas.width = Math.round(overlay.clientWidth * scale); // Setting the size also clears it.
    canvas.height = Math.round(overlay.clientHeight * scale);
    pen.scale(scale, scale);
    pen.strokeStyle = LINE.color;
    pen.lineWidth = LINE.width;
    pen.lineCap = "round";
    pen.lineJoin = "round";
    if (line.length > 1) stroke(0);
  };
  const stop = () => {
    map.off("move", redraw);
    overlay.remove();
  };
  const finish = (finished: Point[] | undefined) => {
    overlay.classList.add("finished");
    onDone(finished);
  };
  map.on("move", redraw);
  redraw();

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
    stroke(-2);
    onChange(line);
  });
  overlay.addEventListener("pointerup", (event) => {
    if (event.pointerId === pointer) finish(line);
  });
  overlay.addEventListener("pointercancel", (event) => {
    if (event.pointerId === pointer) finish(undefined);
  });
  return stop;
}
