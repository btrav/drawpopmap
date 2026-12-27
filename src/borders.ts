import type { StyleSpecification } from "maplibre-gl";

/** Below this zoom the map style leaves out the borders of states and provinces, though the tiles have them. */
const STYLE_ZOOM = 8;
/** Zoomed out further than this, they would fill small countries with lines. */
const LEAST_ZOOM = 2;
/** The style starts naming states at zoom 5, too late for phones. */
const NAME_ZOOM = 4;

/** Show the borders and names of states and provinces from further away. */
export function showRegions(style: StyleSpecification): StyleSpecification {
  const layers = style.layers.flatMap((layer): StyleSpecification["layers"] => {
    if (layer.id === "label_state") return [{ ...layer, minzoom: NAME_ZOOM }];
    // Darker, so that countries still stand out from the regions in them.
    if (layer.id === "boundary_2" && layer.type === "line") {
      return [
        {
          ...layer,
          paint: {
            ...layer.paint,
            "line-color": "#7a7a7a",
            "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.75, 5, 1.75, 12, 3],
          },
        },
      ];
    }
    if (layer.id !== "boundary_3" || layer.type !== "line") return [layer];
    return [
      {
        id: "region-borders",
        type: "line",
        source: layer.source,
        "source-layer": "boundary",
        minzoom: LEAST_ZOOM,
        maxzoom: layer.minzoom ?? STYLE_ZOOM,
        filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
        layout: { "line-join": "round" },
        paint: {
          "line-color": "#a0a0a0",
          "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.5, 4, 1, 8, 1.25],
          "line-opacity": ["interpolate", ["linear"], ["zoom"], 2, 0, 3, 1],
        },
      },
      layer,
    ];
  });
  return { ...style, layers };
}
