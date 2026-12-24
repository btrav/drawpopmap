import { Map, NavigationControl, setWorkerUrl } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { BASE_STYLE_URL, OPENING_BOUNDS } from "./config";

// Without this, the production build leaves out the file that MapLibre loads tiles with.
setWorkerUrl(workerUrl);

function showNotice(message: string): void {
  const notice = document.querySelector<HTMLElement>("#notice")!;
  notice.textContent = message;
  notice.hidden = false;
}

try {
  const map = new Map({
    container: "map",
    style: BASE_STYLE_URL,
    bounds: [...OPENING_BOUNDS],
    fitBoundsOptions: { padding: 24 },
  });
  map.addControl(new NavigationControl({ showCompass: false }));

  let styleLoaded = false;
  map.once("style.load", () => (styleLoaded = true));
  map.on("error", ({ error }) => {
    console.error(error);
    if (!styleLoaded) showNotice("The map couldn't load. Check your connection and reload the page.");
  });
} catch (error) {
  console.error(error);
  showNotice("This browser can't show the map because WebGL is unavailable.");
}
