import type { LayerSpecification, Map, StyleSpecification } from "maplibre-gl";
import { COLORS, DARK_COLORS } from "./areas";

/** Remembers the choice. The pages also read this in their first lines, so that they open in the right theme. */
const KEY = "drawpopmap-theme";
const system = matchMedia("(prefers-color-scheme: dark)");

export const isDark = () => document.documentElement.dataset["theme"] === "dark";
/** The color of an area on the map. In the page, use areaVariable, which follows the theme by itself. */
export const areaColor = (slot: number) => (isDark() ? DARK_COLORS : COLORS)[slot]!;
export const areaVariable = (slot: number) => `var(--area-${slot})`;
/** What goes around the names of areas, so that they stand out from the map. */
export const haloColor = () => (isDark() ? "#111" : "#fff");

/** Lets the browser turn any way of writing a color into numbers. */
const pen = document.createElement("canvas").getContext("2d")!;

/**
 * The dark version of a color in the background map: what was light becomes dark. Roads stay lighter
 * than the land around them, and water is the darkest.
 */
function darken(color: string, { id, type }: LayerSpecification, property: string): string {
  if (type !== "symbol" && id.startsWith("water")) return "#0c1016";
  pen.fillStyle = color;
  const seen = pen.fillStyle as string; // "#rrggbb", or "rgba(…)" if it is see-through.
  const [r, g, b, alpha = 1] = seen.startsWith("#")
    ? [1, 3, 5].map((at) => parseInt(seen.slice(at, at + 2), 16))
    : seen.match(/[\d.]+/g)!.map(Number);
  const light = (Math.max(r!, g!, b!) + Math.min(r!, g!, b!)) / 510;
  let wanted = 0.13 + (1 - light) * 0.5;
  if (property === "text-halo-color") wanted = 0.08;
  else if (type === "symbol") wanted = 0.95 - light * 0.4;
  else if (type === "line") wanted = light > 0.8 ? 0.2 + (light - 0.83) * 0.7 : 0.72 - light * 0.45; // Roads and borders.
  const channels = [r!, g!, b!].map((n) => Math.round(Math.min(255, Math.max(0, n + (wanted - light) * 255))));
  return `rgba(${channels.join()},${alpha})`;
}

/** Change every color in a paint setting, which may be a formula. */
const changeColors = (value: unknown, change: (color: string) => string): unknown =>
  Array.isArray(value)
    ? value.map((part) => changeColors(part, change))
    : typeof value === "string" && /^(#|rgb|hsl)/.test(value)
      ? change(value)
      : value;

type Colors = { layer: LayerSpecification; property: string; value: unknown }[];

/** The colors of a map style, as it comes. */
export const colorsOf = (style: StyleSpecification): Colors =>
  style.layers.flatMap((layer) =>
    Object.entries(layer.paint ?? {})
      .filter(([property]) => property.endsWith("-color"))
      .map(([property, value]) => ({ layer, property, value })),
  );

const inTheme = ({ layer, property, value }: Colors[number]) =>
  isDark() ? changeColors(value, (color) => darken(color, layer, property)) : value;

/** A map style in the current theme. */
export function themed(style: StyleSpecification): StyleSpecification {
  const colors = colorsOf(style);
  return {
    ...style,
    layers: style.layers.map((layer) => ({
      ...layer,
      paint: {
        ...layer.paint,
        ...Object.fromEntries(colors.filter((color) => color.layer === layer).map((color) => [color.property, inTheme(color)])),
      },
    })) as LayerSpecification[],
  };
}

/** Give a map that is already showing the colors of the current theme. */
export function recolor(map: Map, colors: Colors): void {
  for (const color of colors) {
    map.setPaintProperty(color.layer.id, color.property as "line-color", inTheme(color) as string);
  }
}

function apply(dark: boolean): void {
  const { dataset, style } = document.documentElement;
  dataset["theme"] = dark ? "dark" : "light";
  (dark ? DARK_COLORS : COLORS).forEach((color, slot) => style.setProperty(`--area-${slot}`, color));
}

/** The button that switches themes. Until someone presses it, the theme follows their device. */
export function themeButton(onChange: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.id = "theme";
  button.setAttribute("aria-label", "Dark theme");
  button.title = "Dark theme";
  button.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" /></svg>';
  const set = (dark: boolean) => {
    apply(dark);
    button.setAttribute("aria-pressed", String(dark));
  };
  set(isDark());
  button.addEventListener("click", () => {
    set(!isDark());
    try {
      localStorage.setItem(KEY, isDark() ? "dark" : "light");
    } catch {
      // Then it lasts until the page is closed.
    }
    onChange();
  });
  system.addEventListener("change", () => {
    try {
      if (localStorage.getItem(KEY)) return;
    } catch {
      // Nothing could be saved, so follow the device.
    }
    set(system.matches);
    onChange();
  });
  const box = document.createElement("div");
  box.className = "maplibregl-ctrl maplibregl-ctrl-group";
  box.append(button);
  return { onAdd: () => box, onRemove: () => box.remove() };
}
