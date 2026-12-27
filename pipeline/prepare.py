"""Turn 2020 Census blocks into map tiles that the browser can count from.

Usage: python pipeline/prepare.py 08     (or "us" for the 50 states, DC and Puerto Rico)

Reads data/raw/blocks_<state>/ and data/raw/water_<state>/ (see download.py), saves each
finished state in data/prepared/, then runs package.py to write public/data/. States that
are already saved are skipped, so after a failure the same command carries on. Use --redo
after changing this file.

Every block with people is cut along tile borders. Each piece keeps the block's
population, its share of the block's land, and the block's id.
"""

import argparse
import math
import resource
import shutil
import time
from concurrent.futures import ProcessPoolExecutor, as_completed

import numpy as np
import pyogrio
import shapely

from common import DATA, GRID_BITS, TILE_SIZE, expand, official_counts, saved_folder
from package import PIECE, package_all, varint

WORKERS = 3  # States at once. The largest, Texas, needs about 3 GB.


def to_grid(geoms):
    """Longitude/latitude to Web Mercator, in grid units with y pointing down."""

    def project(xy):
        lat = np.radians(xy[:, 1])
        x = (xy[:, 0] + 180) / 360
        y = (1 - np.arcsinh(np.tan(lat)) / math.pi) / 2
        return np.column_stack([x, y]) * 2**GRID_BITS

    return shapely.transform(geoms, project)


def polygons_only(geom):
    """Drop the stray lines and points that cutting or repairing a shape can leave."""
    parts = shapely.get_parts(shapely.get_parts(geom))  # Collections can be nested.
    return shapely.union_all(parts[shapely.get_type_id(parts) == 3])


def valid_polygons(geoms):
    """Repair shapes that cross themselves."""
    geoms = geoms.copy()
    for i in np.flatnonzero(~shapely.is_valid(geoms)):
        # One part at a time: repairing them together fails if one is too thin to survive.
        geoms[i] = polygons_only(shapely.make_valid(shapely.get_parts(geoms[i])))
    return geoms


def load_blocks(state):
    """Read the blocks that have people."""
    zips = sorted((DATA / "raw" / f"blocks_{state}").glob("*.zip"))
    meta, _, wkb, fields = pyogrio.raw.read(
        f"/vsizip/{zips[0]}", columns=["GEOID20", "POP20", "AWATER20"], where="POP20 > 0"
    )
    by_name = dict(zip(meta["fields"], fields))  # Fields come back in file order.
    geoid, pop = by_name["GEOID20"].astype(str), by_name["POP20"].astype(np.int64)
    return geoid, pop, by_name["AWATER20"], shapely.from_wkb(wkb)


def remove_water(state, geoid, needs, geoms):
    """Cut mapped water out of the blocks marked in `needs`, one county at a time."""
    geoms = geoms.copy()
    county = np.array([g[:5] for g in geoid])
    files = {p.name.split("_")[2]: p for p in (DATA / "raw" / f"water_{state}").glob("*.zip")}
    kept_whole = 0
    for code in np.unique(county[needs]):
        rows = np.flatnonzero(needs & (county == code))
        water = valid_polygons(shapely.from_wkb(pyogrio.raw.read(f"/vsizip/{files[code]}")[2]))
        tree = shapely.STRtree(water)
        block_i, water_i = tree.query(geoms[rows], predicate="intersects")
        for i in np.unique(block_i):
            wet = shapely.union_all(water[water_i[block_i == i]])
            dry = polygons_only(shapely.difference(geoms[rows[i]], wet))
            # Rounding can leave specks of an all-water block, so "some land" means over 0.01%.
            if shapely.area(dry) > shapely.area(geoms[rows[i]]) * 1e-4:
                geoms[rows[i]] = dry
            else:
                kept_whole += 1  # Never drop people: houseboats, or mismatched maps.
    return geoms, kept_whole


def split_by_tile(geoms, size):
    """Return (block index, tile x, tile y, piece) for every tile each block touches."""
    b = shapely.bounds(geoms)
    x0, y0 = np.floor(b[:, 0] / size).astype(int), np.floor(b[:, 1] / size).astype(int)
    x1, y1 = np.floor(b[:, 2] / size).astype(int), np.floor(b[:, 3] / size).astype(int)
    nx, ny = x1 - x0 + 1, y1 - y0 + 1
    count = nx * ny
    block = np.repeat(np.arange(len(geoms)), count)
    k = np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count)
    tx, ty = x0[block] + k % nx[block], y0[block] + k // nx[block]
    pieces = geoms[block]
    split = count[block] > 1
    boxes = shapely.box(
        tx[split] * size, ty[split] * size, (tx[split] + 1) * size, (ty[split] + 1) * size
    )
    pieces[split] = shapely.intersection(pieces[split], boxes)
    keep = shapely.area(pieces) > 0
    return block[keep], tx[keep], ty[keep], pieces[keep]


def encode_rings(piece, ox, oy):
    """Encode one piece as Mapbox Vector Tile polygon commands, snapped to the grid."""
    out, cx, cy = bytearray(), 0, 0
    # Water removal can leave polygons nested with stray lines, so unpack two levels.
    for polygon in shapely.get_parts(shapely.get_parts(piece)):
        if shapely.get_type_id(polygon) != 3:
            continue
        for i, ring in enumerate(shapely.get_rings(polygon)):
            xy = np.rint(shapely.get_coordinates(ring)).astype(np.int64) - (ox, oy)
            xy = xy[np.any(xy != np.roll(xy, 1, axis=0), axis=1)]
            x, y = xy[:, 0], xy[:, 1]
            area = int(np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y))
            if len(xy) < 3 or area == 0:
                if i == 0:
                    break  # The outer ring vanished, so its holes go too.
                continue
            if (area > 0) != (i == 0):
                xy = xy[::-1]
            steps = np.diff(xy, axis=0, prepend=[(cx, cy)])
            zigzag = ((steps << 1) ^ (steps >> 63)).ravel().tolist()
            cx, cy = int(xy[-1, 0]), int(xy[-1, 1])
            out += varint(1 << 3 | 1) + b"".join(map(varint, zigzag[:2]))
            out += varint((len(xy) - 1) << 3 | 2) + b"".join(map(varint, zigzag[2:]))
            out += varint(1 << 3 | 7)
    return bytes(out)


def prepare_state(state):
    """Cut up one state's blocks and save the pieces. Returns a line about how it went."""
    start = time.time()
    geoid, pop, water, geoms = load_blocks(state)
    total = int(pop.sum())
    assert total == official_counts()[state], f"{total:,} does not match the official count"
    geoms, kept_whole = remove_water(state, geoid, water > 0, geoms)

    geoms = valid_polygons(to_grid(geoms))
    block, tx, ty, pieces = split_by_tile(geoms, TILE_SIZE)
    del geoms
    encoded = [encode_rings(p, x * TILE_SIZE, y * TILE_SIZE) for p, x, y in zip(pieces, tx, ty)]
    has_shape = np.array([len(e) > 0 for e in encoded])
    # A block too small to survive snapping becomes a one-unit square, so nobody is lost.
    lost = np.setdiff1d(block, block[has_shape])
    for b in lost:
        i = np.flatnonzero(block == b)[0]
        left, top = tx[i] * TILE_SIZE, ty[i] * TILE_SIZE
        x, y = np.floor(shapely.get_coordinates(pieces[i])[0])
        x = min(max(x, left), left + TILE_SIZE - 1)
        y = min(max(y, top), top + TILE_SIZE - 1)
        encoded[i] = encode_rings(shapely.box(x, y, x + 1, y + 1), left, top)
        has_shape[i] = True
    area = np.where(has_shape, shapely.area(pieces), 0)
    share = area / np.bincount(block, area)[block]
    share[share > 1 - 1e-12] = 1  # The whole block.

    keep = np.flatnonzero(has_shape)
    saved = np.zeros(len(keep), PIECE)
    saved["x"], saved["y"], saved["share"] = tx[keep], ty[keep], share[keep]
    saved["block"], saved["population"] = geoid[block[keep]].astype(np.int64), pop[block[keep]]
    saved["size"] = [len(encoded[i]) for i in keep]
    saved["start"] = np.cumsum(saved["size"]) - saved["size"]
    assert len(np.unique(saved["block"])) == len(pop), "some blocks were lost"
    kept = float((saved["population"] * saved["share"]).sum())
    assert abs(kept - total) < 0.01, f"population changed: {total:,} became {kept:,}"

    # Written under another name first, so that a folder with the final name is complete.
    folder = saved_folder(state)
    partial = folder.with_name(folder.name + ".part")
    shutil.rmtree(partial, ignore_errors=True)
    partial.mkdir(parents=True)
    np.save(partial / "pieces.npy", saved)
    np.save(partial / "shapes.npy", np.frombuffer(b"".join(encoded[i] for i in keep), np.uint8))
    shutil.rmtree(folder, ignore_errors=True)
    partial.rename(folder)
    memory = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e6
    return (
        f"population {total:,} in {len(pop):,} blocks; {np.count_nonzero(water):,} had water, "
        f"{kept_whole} all water and kept whole; {len(lost)} tiny; "
        f"{np.count_nonzero(saved['share'] < 1):,} split pieces; "
        f"{time.time() - start:.0f} s, {memory:.1f} GB memory"
    )


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("states", nargs="+")
    args.add_argument("--redo", action="store_true", help="redo states that are already saved")
    args = args.parse_args()
    states = expand(args.states)
    todo = [s for s in states if args.redo or not saved_folder(s).exists()]
    failed = []
    # A new process for each state, so that memory is given back.
    with ProcessPoolExecutor(WORKERS, max_tasks_per_child=1) as pool:
        running = {pool.submit(prepare_state, s): s for s in todo}
        for job in as_completed(running):
            try:
                print(f"{running[job]}: {job.result()}", flush=True)
            except Exception as error:
                failed.append(running[job])
                print(f"{running[job]} FAILED: {error!r}", flush=True)
    if failed:
        raise SystemExit("Some states failed. Run the same command to try them again.")
    package_all(args.states)


if __name__ == "__main__":
    main()
