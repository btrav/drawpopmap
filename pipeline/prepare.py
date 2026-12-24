"""Turn one state's 2020 Census blocks into map tiles that the browser can count from.

Usage: python pipeline/prepare.py 08 --leaf 12

Reads data/raw/blocks_<state>/ and data/raw/water_<state>/ (TIGER/Line 2020 zips).
Writes public/data/<state>_z<leaf>.pmtiles, plus .sums.json with each tile's population.

Every block with people is cut along tile borders. Each piece keeps the block's
population (p). A piece of a split block also has its share of the block's land (s) and
the block's id, so that the pieces can be matched up again.
"""

import argparse
import gzip
import json
import math
import time
from pathlib import Path

import numpy as np
import pyogrio
import shapely
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
SITE_DATA = ROOT / "public" / "data"  # Served with the site.
OFFICIAL_2020 = {"08": 5_773_714, "42": 13_002_700}  # Census Bureau resident population, by state.
GRID_BITS = 24  # Corners snap to a 2^24 world grid: under 2 m on the ground in Colorado.


def to_grid(geoms):
    """Longitude/latitude to Web Mercator, in grid units with y pointing down."""

    def project(xy):
        lat = np.radians(xy[:, 1])
        x = (xy[:, 0] + 180) / 360
        y = (1 - np.arcsinh(np.tan(lat)) / math.pi) / 2
        return np.column_stack([x, y]) * 2**GRID_BITS

    return shapely.transform(geoms, project)


def load_blocks(state):
    zips = sorted((DATA / "raw" / f"blocks_{state}").glob("*.zip"))
    meta, _, wkb, fields = pyogrio.raw.read(
        f"/vsizip/{zips[0]}", columns=["GEOID20", "POP20", "AWATER20"]
    )
    by_name = dict(zip(meta["fields"], fields))  # Fields come back in file order.
    geoid, pop = by_name["GEOID20"].astype(str), by_name["POP20"].astype(np.int64)
    return geoid, pop, by_name["AWATER20"], shapely.from_wkb(wkb)


def remove_water(state, geoid, needs, geoms):
    """Cut mapped water out of the blocks marked in `needs`, one county at a time."""
    geoms = geoms.copy()
    county = np.array([g[:5] for g in geoid])
    kept_whole = 0
    for path in sorted((DATA / "raw" / f"water_{state}").glob("*.zip")):
        rows = np.flatnonzero(needs & (county == path.name.split("_")[2]))
        if not len(rows):
            continue
        water = shapely.make_valid(shapely.from_wkb(pyogrio.raw.read(f"/vsizip/{path}")[2]))
        tree = shapely.STRtree(water)
        block_i, water_i = tree.query(geoms[rows], predicate="intersects")
        for i in np.unique(block_i):
            dry = shapely.difference(
                geoms[rows[i]], shapely.union_all(water[water_i[block_i == i]])
            )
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


def varint(n):
    out = bytearray()
    while n > 127:
        out.append(n & 127 | 128)
        n >>= 7
    out.append(n)
    return bytes(out)


def field(number, payload):
    return varint(number << 3 | 2) + varint(len(payload)) + payload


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


def encode_tile(features, extent):
    """features: (geometry bytes, population, share or None, block id)."""
    values, body = {}, bytearray()

    def value(encoded):
        return varint(values.setdefault(encoded, len(values)))

    for geometry, pop, share, block_id in features:
        tags = varint(0) + value(varint(5 << 3) + varint(pop))
        feature = b""
        if share is not None:
            tags += varint(1) + value(varint(2 << 3 | 5) + np.float32(share).tobytes())
            feature = varint(1 << 3) + varint(block_id)
        feature += field(2, tags) + varint(3 << 3) + varint(3) + field(4, geometry)
        body += field(2, feature)
    layer = field(1, b"blocks") + bytes(body) + field(3, b"p") + field(3, b"s")
    layer += b"".join(field(4, v) for v in values)
    layer += varint(5 << 3) + varint(extent) + varint(15 << 3) + varint(2)
    return gzip.compress(field(3, layer), 9, mtime=0)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("state")
    args.add_argument("--leaf", type=int, default=12)
    args = args.parse_args()
    clock, times = time.time(), {}

    def lap(name):
        nonlocal clock
        times[name] = round(time.time() - clock, 1)
        clock = time.time()

    geoid, pop, water, geoms = load_blocks(args.state)
    total = int(pop.sum())
    print(f"{len(pop):,} blocks, {np.count_nonzero(pop):,} with people, population {total:,}")
    assert total == OFFICIAL_2020[args.state], "does not match the official count"
    lap("read")

    lived = pop > 0
    geoid, pop, water, geoms = geoid[lived], pop[lived], water[lived], geoms[lived]
    geoms, kept_whole = remove_water(args.state, geoid, water > 0, geoms)
    print(f"{np.count_nonzero(water):,} blocks had water; {kept_whole} were all water, kept whole")
    lap("water")

    geoms = shapely.make_valid(to_grid(geoms))
    size = 2 ** (GRID_BITS - args.leaf)
    block, tx, ty, pieces = split_by_tile(geoms, size)
    lap("split")

    encoded = [encode_rings(p, x * size, y * size) for p, x, y in zip(pieces, tx, ty)]
    has_shape = np.array([len(e) > 0 for e in encoded])
    # A block too small to survive snapping becomes a one-unit square, so nobody is lost.
    lost = np.setdiff1d(block, block[has_shape])
    for b in lost:
        i = np.flatnonzero(block == b)[0]
        x, y = np.floor(shapely.get_coordinates(pieces[i])[0])
        x = min(max(x, tx[i] * size), (tx[i] + 1) * size - 1)
        y = min(max(y, ty[i] * size), (ty[i] + 1) * size - 1)
        encoded[i] = encode_rings(shapely.box(x, y, x + 1, y + 1), tx[i] * size, ty[i] * size)
        has_shape[i] = True
    area = np.where(has_shape, shapely.area(pieces), 0)
    share = area / np.bincount(block, area)[block]
    lap("encode")

    order = np.lexsort((block, ty, tx))
    tiles, sums = {}, {}
    for i in order[has_shape[order]]:
        key = (int(tx[i]), int(ty[i]))
        s = None if share[i] > 1 - 1e-12 else float(share[i])
        tiles.setdefault(key, []).append((encoded[i], int(pop[block[i]]), s, int(geoid[block[i]])))
        sums[key] = sums.get(key, 0) + float(pop[block[i]] * share[i])
    out = SITE_DATA / f"{args.state}_z{args.leaf}"
    out.parent.mkdir(parents=True, exist_ok=True)
    sizes = []
    with open(f"{out}.pmtiles", "wb") as f:
        writer = Writer(f)
        for tile_id, key in sorted((zxy_to_tileid(args.leaf, *k), k) for k in tiles):
            data = encode_tile(tiles[key], size)
            sizes.append(len(data))
            writer.write_tile(tile_id, data)
        lon = lambda x: int((x / 2**args.leaf * 360 - 180) * 1e7)
        lat = lambda y: int(
            math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / 2**args.leaf)))) * 1e7
        )
        writer.finalize(
            {
                "tile_type": TileType.MVT,
                "tile_compression": Compression.GZIP,
                "min_zoom": args.leaf,
                "max_zoom": args.leaf,
                "min_lon_e7": lon(tx.min()),
                "min_lat_e7": lat(ty.max() + 1),
                "max_lon_e7": lon(tx.max() + 1),
                "max_lat_e7": lat(ty.min()),
                "center_zoom": args.leaf,
                "center_lon_e7": lon(tx.mean()),
                "center_lat_e7": lat(ty.mean()),
            },
            {"vector_layers": [{"id": "blocks", "fields": {"p": "Number", "s": "Number"}}]},
        )
    Path(f"{out}.sums.json").write_text(
        json.dumps({"zoom": args.leaf, "tiles": [[x, y, round(s, 3)] for (x, y), s in sums.items()]})
    )
    lap("write")

    got = sum(sums.values())
    assert abs(got - total) < 0.01, f"population changed: {total} became {got}"
    q = np.percentile(sizes, [50, 95, 100]) / 1000
    print(
        f"z{args.leaf}: {len(sizes):,} tiles, {sum(sizes) / 1e6:.1f} MB; "
        f"tile kB median {q[0]:.1f}, 95th {q[1]:.0f}, largest {q[2]:.0f}; "
        f"{np.count_nonzero(share < 1 - 1e-12):,} split pieces, {len(lost)} tiny blocks"
    )
    print(f"population kept: {got:,.3f}; seconds: {times}")


if __name__ == "__main__":
    main()
