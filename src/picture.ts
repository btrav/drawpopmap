import { Map, type StyleSpecification } from "maplibre-gl";

/** The size of a picture in pixels: a shape that chat apps and social sites show whole. */
const WIDTH = 1080;
const HEIGHT = 1350;
const MARGIN = 56;
/** How long to wait for the background map. Sharing must follow the tap within 5 seconds. */
const PATIENCE = 3500;

export interface Caption {
  title: string;
  /** Smaller lines below the title. */
  lines: string[];
  /** A last, much smaller line. */
  small?: string;
  credit: string;
  /** Whether the words go on a dark background. */
  dark: boolean;
}

/** Split text into lines that fit, given how to measure it. */
export function wrap(text: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const longer = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && measure(longer) <= width) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

/** Make a picture of the areas on the map, with their numbers below them. */
export async function makePicture(
  style: StyleSpecification,
  bounds: [west: number, south: number, east: number, north: number],
  caption: Caption,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [WIDTH, HEIGHT];
  const context = canvas.getContext("2d")!;
  const write = (font: string, color: string) => {
    context.font = `${font} system-ui, sans-serif`;
    context.fillStyle = color;
  };
  const wide = WIDTH - 2 * MARGIN;
  const measure = (text: string) => context.measureText(text).width;

  // Work out the text first. The map gets the space that is left.
  write("700 64px", "#000");
  const title = wrap(caption.title, wide, measure);
  write("400 38px", "#000");
  const lines = caption.lines.flatMap((line) => wrap(line, wide, measure));
  const top = HEIGHT - (MARGIN + title.length * 74 + lines.length * 52 + (caption.small ? 40 : 0) + 150);

  const box = document.createElement("div");
  // A map needs a place on the page, but nobody should see this one.
  box.style.cssText = `position:fixed;left:-9999px;top:0;width:${WIDTH / 2}px;height:${top / 2}px`;
  box.inert = true;
  document.body.append(box);
  const map = new Map({
    container: box,
    style,
    pixelRatio: 2,
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true },
    bounds,
    fitBoundsOptions: { padding: 24, maxZoom: 17 },
  });
  try {
    await new Promise<void>((resolve) => {
      map.once("idle", () => resolve());
      setTimeout(resolve, PATIENCE); // A picture with part of the background is better than none.
    });
    context.fillStyle = caption.dark ? "#1e2126" : "#fff";
    context.fillRect(0, 0, WIDTH, HEIGHT);
    context.drawImage(map.getCanvas(), 0, 0, WIDTH, top);
  } finally {
    map.remove();
    box.remove();
  }

  let y = top + MARGIN;
  write("700 64px", caption.dark ? "#fff" : "#111");
  for (const line of title) context.fillText(line, MARGIN, (y += 74) - 26);
  write("400 38px", caption.dark ? "#ddd" : "#333");
  for (const line of lines) context.fillText(line, MARGIN, (y += 52) - 14);
  if (caption.small) {
    write("400 26px", caption.dark ? "#b8b8b8" : "#555");
    context.fillText(caption.small, MARGIN, (y += 40) - 12);
  }
  write("700 34px", caption.dark ? "#ff8ab5" : "#c2185b");
  context.fillText("benjamintravis.com/drawpopmap", MARGIN, HEIGHT - 84);
  write("400 20px", caption.dark ? "#b8b8b8" : "#555");
  context.fillText(caption.credit, MARGIN, HEIGHT - 40, wide);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture is empty"))), "image/png"),
  );
}
