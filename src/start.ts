/**
 * Runs first and stays small. If the address holds shapes, it starts counting them right away,
 * because the map takes longest to load and nobody should wait for it to see a number.
 */
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { findEarly } from "./client";
import { readLink } from "./link";
import { describe, describePlace } from "./result";
import { loadPlace, loadShapes } from "./pick";
import { outlineOf } from "./shape";

/** Give a count this many milliseconds before starting the map, which slows everything down. */
const HEAD_START = 600;

const headline = document.querySelector("#headline")!;
const brief = document.querySelector("#brief")!;
const map = import("./main");
const linked = readLink(location.hash);
if (linked) {
  // The page starts out with the introduction.
  headline.textContent = "Counting…";
  brief.textContent = "";
  const titles = linked.shapes.map(async (shape) => {
    if ("place" in shape) {
      const place = await loadPlace(shape.place);
      return place && `${place.name}: ${describePlace(place.counts).title}`;
    }
    const { us, world } = await findEarly(outlineOf(shape)!);
    return describe(us, world).title;
  });
  const counted = Promise.all(titles).then(
    ([first]) => {
      if (titles.length === 1 && first) headline.textContent = first;
    },
    () => {}, // The map asks again, and reports a failure.
  );
  await Promise.race([counted, new Promise((done) => setTimeout(done, HEAD_START))]);
  await loadShapes(linked.shapes); // The map starts out where they are.
}
try {
  (await map).start();
} catch (error) {
  console.error(error);
  headline.textContent = "The map couldn't load";
  brief.textContent = "Check your connection and reload the page.";
}
