"""Put prepared states together into the files that the website reads.

Usage: python pipeline/package.py us     (or a state code such as 08)

A quick last step that only reads what prepare.py saved in data/prepared/, so the layout can
change without working through the blocks again. Writes to public/data/<us or state>/:
  manifest.json         names the other files, and says which tiles are in which file
  totals-<hash>/        how many people are in each tile, see write_totals
  overview.<hash>.bin   roughly where people are, see write_overview
  tiles-<hash>/         the tiles, in small files of neighbors, see write_packs
  _headers              how Cloudflare should serve these files

Hashes depend on what is in the files, so browsers can keep a file forever.

A tile on a state border holds blocks from every state it touches. A block on the border of two
tiles is split, and each piece has its share of the block's land and a number for the block, so
that the pieces can be matched up again. See outlines.py for what is in a tile.
"""

import argparse
import base64
import gzip
import hashlib
import json
import shutil
import time
import zlib
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from pmtiles.tile import zxy_to_tileid

from common import GROWTH, LEAF, SITE_DATA, expand, official_counts, saved_folder
from outlines import SHARES, encode_tile, whole_shares

PACK = 6_200  # Put about this many bytes of tiles in a file. Smaller files mean smaller downloads.
MAX_FILES = 19_990  # Cloudflare's free plan serves up to 20,000 files.
REGION_ZOOM = 6  # Totals come in a file for each tile of this zoom.
OVERVIEW_ZOOM = 9
HASH = 10  # Letters of a file's SHA-256 to put in its name.

# How Cloudflare should serve the files. Only the manifest keeps its name when the data changes.
HEADERS = """/*
  Access-Control-Allow-Origin: *
  X-Content-Type-Options: nosniff
/manifest.json
  Cache-Control: public, max-age=60
/totals*
  Cache-Control: public, max-age=31536000, immutable
/overview*
  Cache-Control: public, max-age=31536000, immutable
/tiles-*
  Cache-Control: public, max-age=31536000, immutable
"""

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


def write_totals(folder, tx, ty, people, unit=1000, later=None):
    """Write how many people are in each tile, with a small file for each region.

    A region is one tile of zoom REGION_ZOOM. Its file is named after its key, y * 64 + x. The
    manifest gets every region's key and people, so that a file is only needed where the line of
    a shape passes through the region.

    A file is gzipped. Inside: the zoom, the number of tiles n, then n gaps between tile keys and
    n populations times `unit`. If there is an estimate for July 2025, n more populations follow. The key is y * 4096 + x, in rising order. All are 4-byte whole
    numbers. The gaps are stored as all their lowest bytes, then all second bytes and so on, and
    the populations likewise.
    """
    key = ty.astype(np.int64) * 2**LEAF + tx
    order = np.argsort(key)
    # Round the running total, not each tile, so that rounding never adds up.
    whole = lambda numbers: np.diff(np.rint(np.cumsum(numbers[order]) * unit), prepend=0)
    people, later = whole(people), None if later is None else whole(later)
    assert people.max() < 2**32, "a tile has too many people to store"
    key, tx, ty = key[order], tx[order], ty[order]
    down = LEAF - REGION_ZOOM
    region = (ty >> down) * 2**REGION_ZOOM + (tx >> down)
    files, sums, later_sums = {}, [], []
    for r in np.unique(region):
        mine = region == r
        head = np.array([LEAF, np.count_nonzero(mine)], "<u4").tobytes()
        data = head + bytes_in_planes(np.diff(key[mine], prepend=0)) + bytes_in_planes(people[mine])
        if later is not None:
            data += bytes_in_planes(later[mine])
            later_sums.append(int(later[mine].sum()) / unit)
        files[int(r)] = gzip.compress(data, 9, mtime=0)
        sums.append(int(people[mine].sum()) / unit)
    every = b"".join(b"%d " % r + hashlib.sha256(data).digest() for r, data in files.items())
    name = f"totals-{hashlib.sha256(every).hexdigest()[:HASH]}"
    (folder / name).mkdir()
    for r, data in files.items():
        (folder / name / f"{r}.bin").write_bytes(data)
    big = max(map(len, files.values())) / 1e3
    print(f"totals {sum(map(len, files.values())) / 1e3:.0f} kB in {len(files)} files, largest {big:.0f} kB")
    print(f"population in tile totals: {people.sum() / unit:,.3f}")
    about = {"folder": name, "zoom": REGION_ZOOM, "unit": unit, "keys": list(files), "people": sums}
    return about if later is None else about | {"later": later_sums}


def write_overview(folder, tx, ty, people):
    """Write roughly where people are, in tiles of zoom OVERVIEW_ZOOM, for the dots in big shapes.

    A gzipped file. Inside: the number of tiles n, then n gaps between tile keys as in the totals.
    Then come n bytes with 8 * log2 of the people, and n bytes with the middle of those people in
    the tile: 16ths of its width * 16 + 16ths of its height.
    """
    side = 2 ** (LEAF - OVERVIEW_ZOOM)
    key, cell = np.unique((ty // side).astype(np.int64) * 2**OVERVIEW_ZOOM + tx // side, return_inverse=True)
    total = np.bincount(cell, people)
    across, down = (
        np.bincount(cell, people * (t % side + 0.5)) / np.maximum(total, 1e-9) / side for t in (tx, ty)
    )
    some = total >= 0.5
    middle = np.floor(across[some] * 16) * 16 + np.floor(down[some] * 16)
    data = np.array([np.count_nonzero(some)], "<u4").tobytes() + bytes_in_planes(np.diff(key[some], prepend=0))
    data += np.rint(8 * np.log2(np.maximum(total[some], 1))).astype(np.uint8).tobytes()
    data = gzip.compress(data + middle.astype(np.uint8).tobytes(), 9, mtime=0)
    name = f"overview.{hashlib.sha256(data).hexdigest()[:HASH]}.bin"
    (folder / name).write_bytes(data)
    print(f"overview {len(data) / 1e3:.0f} kB")
    return name


def load_pieces(states):
    """All saved pieces, and the position of each one's state in `states`."""
    saved = [np.load(saved_folder(s) / "pieces.npy") for s in states]
    return np.concatenate(saved), np.repeat(np.arange(len(states)), [len(p) for p in saved])


def load_all(states):
    """The pieces with their states, their shares in 65535ths, a number for each split block, and
    the growth of each times 10,000, or -1 if estimate.py hasn't run."""
    pieces, state = load_pieces(states)
    shares = whole_shares(pieces["share"], pieces["block"])
    numbers = np.zeros(len(pieces), np.int64)
    split = shares < SHARES
    numbers[split] = np.unique(pieces["block"][split], return_inverse=True)[1]
    growth = np.full(len(pieces), -1, np.int64)
    if GROWTH.exists():
        rates = np.load(GROWTH)
        at = np.searchsorted(rates["block"], pieces["block"])
        assert np.array_equal(rates["block"][at], pieces["block"]), "some blocks have no growth"
        growth = np.rint(rates["growth"][at] * 10_000).astype(np.int64)
    return pieces, state, shares, numbers, growth


def group_tiles(pieces):
    """The tiles as (x, y, PMTiles id) in id order, and the position of each piece's tile."""
    keys, tile = np.unique(pieces["y"].astype(np.int64) << LEAF | pieces["x"], return_inverse=True)
    tx, ty = keys % 2**LEAF, keys >> LEAF
    ids = np.array([zxy_to_tileid(LEAF, x, y) for x, y in zip(tx.tolist(), ty.tolist())])
    order = np.argsort(ids)
    rank = np.empty_like(order)
    rank[order] = np.arange(len(order))
    return tx[order], ty[order], ids[order], rank[tile]


def check_official(pieces, shares, states):
    """Every county, state and the whole must match the official counts."""
    official = official_counts()
    people = pieces["population"] * shares
    county = pieces["block"] // 10**10
    got = {f"{c:05}": n for c, n in enumerate(np.bincount(county, people)) if n}
    want = {c: n for c, n in official.items() if len(c) == 5 and c[:2] in states and n}
    wrong = [c for c in got.keys() | want if abs(got.get(c, 0) - want.get(c, 0)) > 0.01]
    assert not wrong, f"counties that do not match: {sorted(wrong)}"
    for state in states:
        n = sum(v for c, v in got.items() if c[:2] == state)
        assert abs(n - official[state]) < 0.01, f"{state} does not match"
    print(f"{len(want):,} counties and {len(states)} states match the official counts")


def bytes_in_planes(numbers):
    """Numbers as 4 bytes each: all their lowest bytes, then all second bytes and so on."""
    return np.asarray(numbers, "<u4").view(np.uint8).reshape(-1, 4).T.tobytes()


def write_packs(folder, ids, tiles, size):
    """Write gzipped tiles, given in id order, in files of about `size` bytes, named after their first id.

    A file is gzipped as a whole. Inside are the number of tiles n, n gaps between tile ids
    (starting from the file's name), n sizes, then the tiles themselves.
    Returns each file's first id and hash, a hash of each tile, and the size of each tile.
    """
    files, hashes, sizes, waiting = [], [], [], []

    def save():
        first = waiting[0][0]
        gaps = np.diff([i for i, _ in waiting], prepend=first)
        head = np.array([len(waiting)], "<u4").tobytes() + bytes_in_planes(gaps)
        head += bytes_in_planes([len(t) for _, t in waiting])
        data = gzip.compress(head + b"".join(t for _, t in waiting), 9, mtime=0)
        (folder / f"{first}.bin").write_bytes(data)
        files.append((first, hashlib.sha256(data).hexdigest()))
        waiting.clear()

    filled = 0
    for tile_id, tile in zip(ids.tolist(), tiles):
        if waiting and filled + len(tile) > size:
            save()
            filled = 0
        waiting.append((tile_id, gzip.decompress(tile)))
        hashes.append(hashlib.sha256(b"%d " % tile_id + waiting[-1][1]).digest()[:16])
        filled += len(tile)
        sizes.append(len(tile))
    save()
    return files, b"".join(hashes), sizes


def finish(folder, written, regions, overview):
    """Write the manifest and the web headers.

    The version is of what is in the tiles, so packing them in other files doesn't change it.
    The folder's name does change then, because browsers keep the files.
    """
    files, hashes, sizes = zip(*written)
    files = [f for part in files for f in part]
    count = len(files) + len(regions["keys"]) + 1
    assert count <= MAX_FILES, f"{count:,} files are too many"
    version = hashlib.sha256(b"".join(hashes)).hexdigest()[:HASH]
    every = "".join(f"{first} {digest} " for first, digest in files)
    tiles = f"tiles-{hashlib.sha256(every.encode()).hexdigest()[:HASH]}"
    (folder / "tiles").rename(folder / tiles)
    first_ids = bytes_in_planes(np.diff([first for first, _ in files], prepend=0))
    packed = base64.b64encode(zlib.compress(first_ids, 9)).decode()
    tiles_about = {"folder": tiles, "firstIds": packed}
    manifest = {"version": version, "regions": regions, "overview": overview, "tiles": tiles_about}
    (folder / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")) + "\n")
    (folder / "_headers").write_text(HEADERS)
    sizes = np.concatenate(sizes)
    q = np.percentile(sizes, [50, 95, 100]) / 1000
    stored = [path.stat().st_size for path in (folder / tiles).iterdir()]
    print(
        f"{len(sizes):,} tiles, kB median {q[0]:.1f}, 95th {q[1]:.0f}, largest {q[2]:.0f}; "
        f"in {len(stored):,} files, {sum(stored) / 1e6:.0f} MB, largest {max(stored) / 1e3:.0f} kB"
    )


def write_tiles(states, folder, first, last):
    """Write the tiles with ids from first to last. See write_packs."""
    pieces, state, shares, numbers, growth = load_all(states)
    tx, ty, ids, tile = group_tiles(pieces)
    order = np.argsort(tile, kind="stable")  # Keeps the order of blocks within a tile.
    ends = np.cumsum(np.bincount(tile))
    shapes = [np.load(saved_folder(s) / "shapes.npy", mmap_mode="r") for s in states]
    mine = np.flatnonzero((ids >= first) & (ids <= last))

    def encoded():
        for t in mine:
            i = order[ends[t - 1] if t else 0 : ends[t]]
            sizes = pieces["size"][i].astype(np.int64)
            data = np.concatenate(
                [shapes[state[k]][at : at + size] for k, at, size in zip(i, pieces["start"][i], sizes)]
            )
            people = pieces["population"][i].astype(np.int64)
            tile_data = encode_tile(data, np.cumsum(sizes) - sizes, sizes, people, shares[i], numbers[i], growth[i])
            yield gzip.compress(tile_data.tobytes(), 9, mtime=0)

    return write_packs(folder / "tiles", ids[mine], encoded(), PACK)


def package(states, name):
    start = time.time()
    pieces, state, shares, _, growth = load_all(states)
    check_official(pieces, shares / SHARES, states)
    folder = SITE_DATA / name
    shutil.rmtree(folder, ignore_errors=True)
    (folder / "tiles").mkdir(parents=True)

    tx, ty, ids, tile = group_tiles(pieces)
    people = np.bincount(tile, pieces["population"] * shares / SHARES)
    later = None
    if growth[0] >= 0:
        later = np.bincount(tile, pieces["population"] * shares / SHARES * growth / 10_000)
        print(f"July 2025: {later.sum():,.0f} people")
    regions = write_totals(folder, tx, ty, people, later=later)
    overview = write_overview(folder, tx, ty, people)

    # Share the work out by the size of the shapes.
    filled = np.cumsum(np.bincount(tile, pieces["size"]))
    count = min(3, len(ids))
    groups = np.split(ids, np.searchsorted(filled, filled[-1] * np.arange(1, count) / count))
    groups = [g for g in groups if len(g)]
    jobs = [(states, folder, int(g[0]), int(g[-1])) for g in groups]
    with ProcessPoolExecutor(3) as pool:
        written = list(pool.map(write_tiles, *zip(*jobs)))
    finish(folder, written, regions, overview)

    low, high = np.full(len(ids), len(states)), np.zeros(len(ids), int)
    np.minimum.at(low, tile, state)
    np.maximum.at(high, tile, state)
    print(f"{np.count_nonzero(low < high):,} tiles with more than one state")
    print(f"{time.time() - start:.0f} s")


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
