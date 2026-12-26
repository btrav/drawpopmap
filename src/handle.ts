import type { Map } from "maplibre-gl";
import type { Point } from "./circle";

/** Dragging starts after this many pixels, so that a tap doesn't move anything. */
const DRAG = 4;
/** Dragging this close to the edge of the map, in pixels, moves the map along. */
const EDGE = 36;
const EDGE_SPEED = 10;
/** Pixels to move for each press of an arrow key, and with Shift. */
const STEP = 10;
const BIG_STEP = 60;
/** An arrow key has let go of the shape after this many milliseconds. */
const PAUSE = 800;
/** The handle goes below shapes that are smaller than this on screen, so they stay visible. */
const SMALL = 90;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * A round button in the middle of a shape, to move it with by dragging or with the arrow keys.
 * It is a handle, not the whole shape, so that dragging anywhere else still moves the map.
 */
export function createHandle(
  map: Map,
  on: {
    start(byKeyboard: boolean): void;
    /** Returns where the middle of the shape ended up. */
    move(to: Point): Point;
    drop(): void;
    cancel(): void;
  },
) {
  const button = document.createElement("button");
  button.type = "button";
  button.id = "handle";
  button.hidden = true;
  button.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v20M2 12h20M8.5 5.5 12 2l3.5 3.5M8.5 18.5 12 22l3.5-3.5M5.5 8.5 2 12l3.5 3.5M18.5 8.5 22 12l-3.5 3.5"/></svg>';
  map.getContainer().append(button);

  let middle: Point = [0, 0];
  let outline: Point[] = [];
  let down: { id: number; x: number; y: number; atX: number; atY: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let holding = false;

  /** Where the middle is on screen, on the copy of the world that is nearest. */
  const spot = () => {
    const turns = holding ? 0 : Math.round((map.getCenter().lng - middle[0]) / 360);
    return map.project([middle[0] + turns * 360, middle[1]]);
  };
  const follow = () => {
    if (button.hidden) return;
    const { x, y } = spot();
    const base = map.project(middle);
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    if (!holding) {
      for (const point of outline) {
        const p = map.project(point);
        [left, right] = [Math.min(left, p.x), Math.max(right, p.x)];
        [top, bottom] = [Math.min(top, p.y), Math.max(bottom, p.y)];
      }
      below = Math.max(right - left, bottom - top) < SMALL ? Math.max(bottom - base.y + 28, named ? 62 : 0) : 0;
    }
    button.style.transform = `translate(${x}px, ${y + below}px) translate(-50%, -50%)`;
  };
  let below = 0;
  let named = false; // Whether its name shows on the map, which must stay readable.
  map.on("move", follow);

  const release = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    down = undefined;
    holding = false;
  };
  const start = (byKeyboard: boolean) => {
    const { x, y } = spot();
    middle = map.unproject([x, y]).toArray() as Point; // The nearest copy, from here on.
    holding = true;
    on.start(byKeyboard);
  };
  const moveTo = (x: number, y: number) => {
    middle = on.move(map.unproject([x, y]).toArray() as Point);
    follow();
  };
  const drop = () => {
    const held = holding;
    release();
    if (held) on.drop();
  };

  /** While the pointer rests near an edge, keep moving the map. */
  const nudge = () => {
    frame = requestAnimationFrame(nudge);
    if (!down) return;
    const { left, top, right, bottom } = map.getContainer().getBoundingClientRect();
    const toward = (at: number, from: number, to: number) =>
      at < from + EDGE ? -EDGE_SPEED : at > to - EDGE ? EDGE_SPEED : 0;
    const by: [number, number] = [toward(down.x, left, right), toward(down.y, top, bottom)];
    if (!by[0] && !by[1]) return;
    map.panBy(by, { duration: 0 });
    moveTo(down.x - down.atX, down.y - down.atY);
  };

  button.addEventListener("pointerdown", (event) => {
    if (down || event.button !== 0) return;
    drop(); // The arrow keys may still be holding it.
    const { x, y } = spot();
    down = { id: event.pointerId, x: event.clientX, y: event.clientY, atX: event.clientX - x, atY: event.clientY - y };
    button.setPointerCapture(event.pointerId);
  });
  button.addEventListener("pointermove", (event) => {
    if (event.pointerId !== down?.id) return;
    if (!holding) {
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) < DRAG) return;
      start(false);
      nudge();
    }
    [down.x, down.y] = [event.clientX, event.clientY];
    moveTo(down.x - down.atX, down.y - down.atY);
  });
  button.addEventListener("pointerup", (event) => {
    if (event.pointerId === down?.id) drop();
  });
  button.addEventListener("pointercancel", (event) => {
    if (event.pointerId !== down?.id) return;
    const held = holding;
    release();
    if (held) on.cancel();
  });
  button.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && holding && !down) drop();
    const arrow = ARROWS[event.key];
    if (!arrow || down) return;
    event.preventDefault();
    if (!holding) start(true);
    const { x, y } = map.project(middle);
    const step = event.shiftKey ? BIG_STEP : STEP;
    moveTo(x + arrow[0] * step, y + arrow[1] * step);
    clearTimeout(timer);
    timer = setTimeout(drop, PAUSE);
  });
  button.addEventListener("blur", () => {
    if (!down) drop();
  });

  return {
    show(area: { middle: Point; outline: Point[]; color: string; name: string; named: boolean }) {
      ({ middle, outline, named } = area);
      button.style.setProperty("--color", area.color);
      button.setAttribute("aria-label", `Move ${area.name}. Drag it, or use the arrow keys.`);
      button.hidden = false;
      follow();
    },
    hide: () => (button.hidden = true),
    /** Draw attention to the handle, and let the arrow keys move it right away. */
    point(focus: boolean) {
      button.classList.remove("new");
      void button.offsetWidth; // So that it starts again.
      button.classList.add("new");
      if (focus) button.focus();
    },
    /** Forget a move that is going on. */
    release,
  };
}
