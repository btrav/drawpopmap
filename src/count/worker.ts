/**
 * Counts people in the background, so that a busy map can't hold it up. client.ts talks to it.
 */
import { EARLY_TILES, KEPT_TILES, MAX_US_TILES, MAX_WORLD_TILES } from "../config";
import { hasEstimate, type Counts } from "../result";
import { TileCache } from "./cache";
import { countAnywhere, peopledTiles, ringPerWorld, type Count } from "./count";
import { openData, webFiles, type Data } from "./data";
import { findDots, type Dots } from "./dots";
import { Refused } from "./download";
import { countWorld } from "./world";

/** A ring in grid units, and whether it comes near enough to the US to need its data. */
interface Place {
  ring: number[];
  nearUS: boolean;
  /** Whether it is all in the US, so that it needs nothing else. */
  isUS?: boolean;
}
export type Request =
  /** Where the data is. This comes first. */
  | { type: "start"; us: string; world: string | undefined }
  | ({ type: "count"; id: number } & Place)
  /** Find where the people in a ring are. */
  | ({ type: "dots"; id: number } & Place)
  /** Get ready for a shape somewhere here. */
  | ({ type: "prepare" } & Place)
  /** Load the tiles that a line touches, unless it is a long one. `isNew` is for its first part. */
  | ({ type: "load"; isNew: boolean } & Place);
export type Reply = { id: number; found: Counts | Dots } | { id: number; error: string };

const NOBODY: Count = { population: 0, low: 0, high: 0, later: 0, tilesLoaded: 0, tilesApproximated: 0 };

/** Opens a set of data when it is first needed, and again after a failure. */
function opener(folder: string) {
  let opened: Promise<Data & { tiles: TileCache }> | undefined;
  return {
    open() {
      opened ??= openData(webFiles(new URL(folder)))
        .then((data) => {
          const tiles = new TileCache(data.loadTile, KEPT_TILES);
          return { ...data, tiles, loadTile: (x: number, y: number) => tiles.get(x, y) };
        })
        .catch((error: unknown) => {
          opened = undefined;
          throw error;
        });
      return opened;
    },
    forget: () => (opened = undefined),
  };
}
let us: ReturnType<typeof opener>;
let world: ReturnType<typeof opener> | undefined;

async function count({ ring, nearUS }: Place): Promise<Counts> {
  // Most of the world needs nothing from the US data, so don't download it there.
  const [usCount, elsewhere] = await Promise.all([
    nearUS || !world ? us.open().then(async (data) => ({ ...(await countAnywhere(ring, data, MAX_US_TILES)), version: data.version })) : undefined,
    world?.open().then(async (data) => ({ ...(await countWorld(ring, data, MAX_WORLD_TILES)), version: data.version })),
  ]);
  const { version, ...found } = usCount ?? { ...NOBODY, version: undefined };
  // A US-only number doesn't change when the world's data does, so its link shouldn't either.
  const worldVersion = !usCount || hasEstimate(elsewhere?.population) ? elsewhere?.version : undefined;
  return { us: found, world: elsewhere?.population, versions: [version, worldVersion] };
}

const setsFor = ({ nearUS, isUS }: Place) =>
  Promise.all([nearUS || !world ? us.open() : undefined, isUS ? undefined : world?.open()]).then((sets) => sets.filter((set) => !!set));

let started = 0; // Tiles loaded early for the line being drawn.
async function loadEarly(place: Place) {
  const sets = await setsFor(place);
  for (const part of ringPerWorld(place.ring)) {
    await Promise.all(
      sets.map(async ({ gridsOn, tiles }) => {
        // Without the totals, we don't know which tiles have people.
        for (const grid of await gridsOn(part)) {
          for (const [x, y] of peopledTiles(part, grid)) {
            if (started >= EARLY_TILES) return;
            if (tiles.has(x, y)) continue;
            started++;
            tiles.get(x, y).catch(() => {}); // Counting asks again, and reports a failure.
          }
        }
      }),
    );
  }
}

async function prepare(place: Place) {
  const sets = await setsFor(place);
  for (const part of ringPerWorld(place.ring)) for (const { tilesFor } of sets) await tilesFor(part);
}

addEventListener("message", ({ data: request }: MessageEvent<Request>) => {
  if (request.type === "start") {
    us = opener(request.us);
    world = request.world ? opener(request.world) : undefined;
  } else if (request.type === "count") {
    const { id } = request;
    count(request)
      .catch((error: unknown) => {
        // The data files were replaced while the page was open, so look up the new ones.
        if (!(error instanceof Refused && error.status === 404)) throw error;
        us.forget();
        world?.forget();
        return count(request);
      })
      .then(
        (found) => postMessage({ id, found } satisfies Reply),
        (error: unknown) => postMessage({ id, error: String(error) } satisfies Reply),
      );
  } else if (request.type === "dots") {
    const { id, ring } = request;
    setsFor(request)
      .then((sets) => findDots(ring, sets))
      .then(
        (found) => postMessage({ id, found } satisfies Reply),
        (error: unknown) => postMessage({ id, error: String(error) } satisfies Reply),
      );
  } else {
    // This is only a head start, so a failure doesn't matter yet.
    if (request.type === "load" && request.isNew) started = 0;
    (request.type === "load" ? loadEarly(request) : prepare(request)).catch(() => {});
  }
});
