"""Put prepared states together into the files that the website reads.

Usage: python pipeline/package.py us     (or a state code such as 08)

A quick last step that only reads what prepare.py saved in data/prepared/, so the layout can
change without working through the blocks again. Writes to public/data/<us or state>/:
  manifest.json         names the other files, and says which tiles are in which file
  totals.<hash>.bin     how many people are in each tile, see encode_totals
  tiles-1.<hash>.pmtiles, -2 and so on, each with a continuous range of PMTiles tile ids

The hash is of the file's contents, so browsers can keep a file forever.

A tile on a state border holds blocks from every state it touches. Each block in a tile has
its population (p). A piece of a split block also has its share of the block's land (s) and
the block's id, so that the pieces can be matched up again.
"""

import argparse
import gzip
import hashlib
import json
import math
import shutil
import time
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer

from common import LEAF, SITE_DATA, TILE_SIZE, expand, official_counts, saved_folder

MAX_FILE = 512e6  # Cloudflare's free plan caches files up to this size.
HASH = 10  # Letters of a file's SHA-256 to put in its name.

# One piece of a block, as saved by prepare.py. "block" is the Census GEOID, so another
# number per block (such as a 2025 estimate) can be looked up here without preparing again.
PIECE = np.dtype(
    [("x", "i4"), ("y", "i4"), ("block", "i8"), ("population", "i4"), ("share", "f8"),
     ("start", "i8"), ("size", "i4")]
)  # fmt: skip


def varint(n):
    out = bytearray()
    while n > 127:
        out.append(n & 127 | 128)
        n >>= 7
    out.append(n)
    return bytes(out)


def field(number, payload):
    return varint(number << 3 | 2) + varint(len(payload)) + payload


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


def encode_totals(tx, ty, people, unit=1000):
    """Tile totals as gzipped numbers, laid out to compress well.

    Inside: the zoom, the number of tiles n, then n gaps between tile keys and n populations
    times `unit`. The key is y * 4096 + x, in rising order. All are 4-byte whole numbers. The
    gaps are stored as all their lowest bytes, then all second bytes and so on, and the
    populations likewise.
    """
    key = ty.astype(np.int64) * 2**LEAF + tx
    order = np.argsort(key)
    # Round the running total, not each tile, so that rounding never adds up.
    people = np.diff(np.rint(np.cumsum(people[order]) * unit), prepend=0)
    assert people.max() < 2**32, "a tile has too many people to store"
    planes = lambda v: v.astype("<u4").view(np.uint8).reshape(-1, 4).T.tobytes()
    head = np.array([LEAF, len(key)], "<u4").tobytes()
    data = head + planes(np.diff(key[order], prepend=0)) + planes(people)
    return gzip.compress(data, 9, mtime=0), people.sum() / unit


def load_pieces(states):
    """All saved pieces, and the position of each one's state in `states`."""
    saved = [np.load(saved_folder(s) / "pieces.npy") for s in states]
    return np.concatenate(saved), np.repeat(np.arange(len(states)), [len(p) for p in saved])


def group_tiles(pieces):
    """The tiles as (x, y, PMTiles id) in id order, and the position of each piece's tile."""
    keys, tile = np.unique(pieces["y"].astype(np.int64) << LEAF | pieces["x"], return_inverse=True)
    tx, ty = keys % 2**LEAF, keys >> LEAF
    ids = np.array([zxy_to_tileid(LEAF, x, y) for x, y in zip(tx.tolist(), ty.tolist())])
    order = np.argsort(ids)
    rank = np.empty_like(order)
    rank[order] = np.arange(len(order))
    return tx[order], ty[order], ids[order], rank[tile]


def check_official(pieces, states):
    """Every county, state and the whole must match the official counts."""
    official = official_counts()
    people = pieces["population"] * pieces["share"]
    county = pieces["block"] // 10**10
    got = {f"{c:05}": n for c, n in enumerate(np.bincount(county, people)) if n}
    want = {c: n for c, n in official.items() if len(c) == 5 and c[:2] in states and n}
    wrong = [c for c in got.keys() | want if abs(got.get(c, 0) - want.get(c, 0)) > 0.01]
    assert not wrong, f"counties that do not match: {sorted(wrong)}"
    for state in states:
        n = sum(v for c, v in got.items() if c[:2] == state)
        assert abs(n - official[state]) < 0.01, f"{state} does not match"
    print(f"{len(want):,} counties and {len(states)} states match the official counts")


def write_file(folder, number, tx, ty, ids, tiles, tile_type, metadata):
    """Write tiles, given in the order of their ids, as one file. Returns its name and tile sizes."""
    sizes = []
    path = folder / f"tiles-{number}.pmtiles"
    with open(path, "wb") as f:
        writer = Writer(f)
        for tile_id, data in zip(ids.tolist(), tiles):
            sizes.append(len(data))
            writer.write_tile(tile_id, data)
        lon = lambda x: int((x / 2**LEAF * 360 - 180) * 1e7)
        lat = lambda y: int(
            math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / 2**LEAF)))) * 1e7
        )
        writer.finalize(
            {
                "tile_type": tile_type,
                "tile_compression": Compression.GZIP,
                "min_zoom": LEAF,
                "max_zoom": LEAF,
                "min_lon_e7": lon(tx.min()),
                "min_lat_e7": lat(ty.max() + 1),
                "max_lon_e7": lon(tx.max() + 1),
                "max_lat_e7": lat(ty.min()),
                "center_zoom": LEAF,
                "center_lon_e7": lon(tx.mean()),
                "center_lat_e7": lat(ty.mean()),
            },
            metadata,
        )
    assert path.stat().st_size < MAX_FILE, f"{path.name} is too big"
    with open(path, "rb") as f:
        digest = hashlib.file_digest(f, "sha256").hexdigest()[:HASH]
    return path.rename(folder / f"tiles-{number}.{digest}.pmtiles").name, sizes


def write_tiles(states, folder, number, first, last):
    """Write the tiles with ids from first to last as one file. Returns its name and tile sizes."""
    pieces, state = load_pieces(states)
    tx, ty, ids, tile = group_tiles(pieces)
    order = np.argsort(tile, kind="stable")  # Keeps the order of blocks within a tile.
    ends = np.cumsum(np.bincount(tile))
    shapes = [np.load(saved_folder(s) / "shapes.npy", mmap_mode="r") for s in states]
    mine = np.flatnonzero((ids >= first) & (ids <= last))

    def encoded():
        for t in mine:
            features = []
            for i in order[ends[t - 1] if t else 0 : ends[t]]:
                _, _, block, people, share, start, size = pieces[i].item()
                shape = shapes[state[i]][start : start + size].tobytes()
                features.append((shape, people, None if share == 1 else share, block))
            yield encode_tile(features, TILE_SIZE)

    layers = {"vector_layers": [{"id": "blocks", "fields": {"p": "Number", "s": "Number"}}]}
    return write_file(
        folder, number, tx[mine], ty[mine], ids[mine], encoded(), TileType.MVT, layers
    )


def package(states, name):
    start = time.time()
    pieces, state = load_pieces(states)
    check_official(pieces, states)
    folder = SITE_DATA / name
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)

    tx, ty, ids, tile = group_tiles(pieces)
    people = np.bincount(tile, pieces["population"] * pieces["share"])
    totals, kept = encode_totals(tx, ty, people)
    totals_name = f"totals.{hashlib.sha256(totals).hexdigest()[:HASH]}.bin"
    (folder / totals_name).write_bytes(totals)

    # Tiles end up smaller than the shapes in them, so files with up to 0.9 * MAX_FILE of
    # shapes are small enough.
    filled = np.cumsum(np.bincount(tile, pieces["size"]))
    count = math.ceil(filled[-1] / (MAX_FILE * 0.9))
    cuts = np.searchsorted(filled, filled[-1] * np.arange(1, count) / count)
    groups = np.split(ids, cuts)
    first, last = [int(g[0]) for g in groups], [int(g[-1]) for g in groups]
    numbers = range(1, count + 1)
    with ProcessPoolExecutor(3) as pool:
        written = pool.map(write_tiles, [states] * count, [folder] * count, numbers, first, last)
        names, sizes = zip(*written)
    tiles = [{"file": n, "firstId": a, "lastId": b} for n, a, b in zip(names, first, last)]
    version = hashlib.sha256("".join([totals_name, *names]).encode()).hexdigest()[:HASH]
    manifest = {"version": version, "totals": totals_name, "tiles": tiles}
    (folder / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")

    low, high = np.full(len(ids), len(states)), np.zeros(len(ids), int)
    np.minimum.at(low, tile, state)
    np.maximum.at(high, tile, state)
    sizes = np.concatenate(sizes)
    q = np.percentile(sizes, [50, 95, 100]) / 1000
    print(
        f"{len(sizes):,} tiles ({np.count_nonzero(low < high):,} with more than one state), "
        f"{sizes.sum() / 1e6:.1f} MB; "
        f"tile kB median {q[0]:.1f}, 95th {q[1]:.0f}, largest {q[2]:.0f}"
    )
    for path in sorted(folder.iterdir()):
        print(f"{name}/{path.name}: {path.stat().st_size / 1e6:.3f} MB")
    print(f"population in tile totals: {kept:,.3f}; {time.time() - start:.0f} s")


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("states", nargs="+")
    args = args.parse_args()
    package_all(args.states)


def package_all(names):
    """Each state becomes its own set of files, and "us" is one set with every state."""
    for name in names:
        package(expand([name]), name)


if __name__ == "__main__":
    main()
