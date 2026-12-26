"""Turn the GHS-POP world population grid into the files that the website reads.

Usage: python pipeline/world.py      (needs 6 GB of disk to download, and about 5 minutes)

GHS-POP R2023A, from the European Commission's Joint Research Centre, estimates how many
people live in every 100 m square of the world in 2020. It is on the Mollweide projection, where
each row of squares follows a line of latitude and every square covers the same area.

Writes to public/data/world/:
  manifest.json              names the other files, as for the US, plus "format": "cells"
  totals-<x>-<y>.<hash>.bin  tenths of people in each tile, one file per zoom 3 tile of the world
  tiles-<n>.<hash>.pmtiles   the peopled squares in each tile, see encode_tiles
"""

import hashlib
import json
import math
import shutil
import subprocess
import tarfile
import time
import urllib.request
import warnings
import zlib
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pyogrio
import rasterio
import shapely
from pmtiles.tile import TileType, zxy_to_tileid
from rasterio.features import rasterize
from rasterio.windows import Window

from common import DATA, LEAF, SITE_DATA
from package import HASH, MAX_FILE, encode_totals, write_file

SOURCE = (
    "https://jrc-ghsl.s3.eu-central-1.amazonaws.com/ghs-pop/r2023a/54009/100m/2020/"
    "GHS_POP_E2020_GLOBE_R2023A_54009_100_V1_0.tif"
)
SOURCE_SHA256 = "28b42908818242fdc0bd690f8a6febce454b3c02765389ff7a4ddd0c21aa9d3b"
OUTLINES = "https://registry.npmjs.org/world-atlas/-/world-atlas-2.0.2.tgz"  # Natural Earth.
RAW = DATA / "world"
GRID = RAW / "ghs_pop_2020_100m.tif"
WORK = DATA / "prepared" / "world"

CELL = 100  # Metres along each side of a square.
WEST, NORTH = -18_041_000, 9_000_000  # Corner of the grid.
RADIUS = 6_378_137
BLOCK = 512  # The file stores squares in blocks of this many rows and columns.
UNIT = 10  # People are stored in tenths.
BAND = 8  # Rows of tiles to work on at once.
PART_ZOOM = 3
WORKERS = 4


def sin_theta(row):
    """Mollweide's own angle for a line this many squares below the top of the grid."""
    return (NORTH - np.asarray(row) * CELL) / (math.sqrt(2) * RADIUS)


def tile_row(row):
    """How far down the Web Mercator world a line of the grid is, in tiles."""
    theta = np.arcsin(sin_theta(row))
    sin_lat = np.clip((2 * theta + np.sin(2 * theta)) / math.pi, -1, 1)
    return (0.5 - np.arctanh(np.clip(sin_lat, -0.9999999, 0.9999999)) / (2 * math.pi)) * 2**LEAF


def tile_column(row, column):
    """How far across the world a point of the grid is, in tiles."""
    turn = (WEST + column * CELL) / (4 * math.sqrt(2) * RADIUS * np.sqrt(1 - sin_theta(row) ** 2))
    return (turn + 0.5) * 2**LEAF


def download():
    RAW.mkdir(parents=True, exist_ok=True)
    if not GRID.exists():
        part = GRID.with_suffix(".part")
        subprocess.run(["curl", "-fL", "--retry", "5", "-C", "-", "-o", part, SOURCE], check=True)
        with open(part, "rb") as f:
            assert hashlib.file_digest(f, "sha256").hexdigest() == SOURCE_SHA256, "bad download"
        part.rename(GRID)
    outlines = RAW / "countries-10m.json"
    if not outlines.exists():
        archive, _ = urllib.request.urlretrieve(OUTLINES)
        with tarfile.open(archive) as tar:
            outlines.write_bytes(tar.extractfile("package/countries-10m.json").read())
    return outlines


def draw_countries(outlines):
    """A 1 km picture of which country each place is in, only used to check the totals."""
    info, _, shapes, fields = pyogrio.raw.read(outlines, layer="countries")
    names = fields[list(info["fields"]).index("name")]
    lng_lat = shapely.make_valid(shapely.from_wkb(shapes))

    def project(points):
        lat = np.radians(np.clip(points[:, 1], -89.9, 89.9))
        theta = lat.copy()
        for _ in range(30):
            theta -= (2 * theta + np.sin(2 * theta) - math.pi * np.sin(lat)) / (
                2 + 2 * np.cos(2 * theta)
            )
        x = 2 * math.sqrt(2) / math.pi * RADIUS * np.radians(points[:, 0]) * np.cos(theta)
        return np.column_stack([x, math.sqrt(2) * RADIUS * np.sin(theta)])

    flat = shapely.transform(lng_lat, project)
    wide = rasterio.Affine(10 * CELL, 0, WEST, 0, -10 * CELL, NORTH)
    picture = rasterize(
        [(s, i + 1) for i, s in enumerate(flat)], (18_000, 36_082), transform=wide, dtype="uint16"
    )
    np.save(WORK / "countries.npy", picture)
    return ["(coast and sea)", *map(str, names)]


def find_people():
    """The columns of blocks to read in each row of blocks, and which row of tiles each line is in.

    Most of the world is empty, stored as the same few bytes again and again. Reading one block
    of each kind is enough to know that the rest have nobody in them.
    """
    empty = {}
    with rasterio.open(GRID) as grid, open(GRID, "rb") as raw:
        down, wide = (math.ceil(n / BLOCK) for n in (grid.height, grid.width))
        tiles_down = np.floor(tile_row(np.arange(grid.height) + 0.5)).astype(np.int64)
        busy = [[] for _ in range(down)]
        for r in range(down):
            for c in range(wide):
                tag = lambda name: int(grid.get_tag_item(f"{name}_{c}_{r}", "TIFF", bidx=1) or 0)
                size = tag("BLOCK_SIZE")
                if size > 10_000:
                    busy[r].append(c)
                elif size:
                    raw.seek(tag("BLOCK_OFFSET"))
                    data = raw.read(size)
                    if data not in empty:
                        window = Window(c * BLOCK, r * BLOCK, BLOCK, BLOCK)
                        empty[data] = not (grid.read(1, window=window) > 0).any()
                    if not empty[data]:
                        busy[r].append(c)
    return busy, tiles_down


def varints(numbers):
    """Variable-length bytes for all the numbers, and how many bytes each takes."""
    size = np.ones(len(numbers), np.int8)
    for bits in (7, 14, 21, 28):
        size += numbers >= 1 << bits
    columns = np.arange(5)
    out = (numbers[:, None] >> (7 * columns)) & 127
    out |= np.where(columns < size[:, None] - 1, 128, 0)
    return out.astype(np.uint8)[columns < size[:, None]], size


def encode_tiles(tile, row, column, people):
    """Pack squares that are sorted by tile, row and column. Yields the bytes of each tile.

    Each tile is gzipped. Inside are variable-length numbers: the first row, the first column,
    the width in columns and the number of squares n, then n gaps and n populations in tenths.
    Counting along each row and then down, gaps are the steps from one peopled square to the next.
    """
    first = np.flatnonzero(np.diff(tile, prepend=-1))
    count = np.diff(np.append(first, len(tile)))
    top = row[first]
    left = np.minimum.reduceat(column, first)
    width = np.maximum.reduceat(column, first) - left + 1
    each = np.repeat(np.arange(len(first)), count)
    place = (row - top[each]).astype(np.int64) * width[each] + column - left[each]
    gap = np.diff(place, prepend=0)
    gap[first] = place[first]
    head, head_size = varints(np.column_stack([top, left, width, count]).ravel().astype(np.int64))
    parts = [(head, head_size, 4 * np.arange(len(first) + 1))]
    ends = np.append(first, len(tile))
    parts += [(*varints(v), ends) for v in (gap, people)]
    slices = []
    for data, size, edges in parts:
        at = np.concatenate([[0], np.cumsum(size, dtype=np.int64)])[edges].tolist()
        slices.append((data.tobytes(), at))
    for i in range(len(first)):
        packer = zlib.compressobj(9, wbits=31)  # A gzip file with no date, so runs always match.
        body = b"".join(data[at[i] : at[i + 1]] for data, at in slices)
        yield packer.compress(body) + packer.flush()


def pack_band(first_row, tiles_down, blocks):
    """Pack some rows of tiles. Returns people by country in the source and as stored."""
    warnings.filterwarnings("ignore")
    rows = np.flatnonzero((tiles_down >= first_row) & (tiles_down < first_row + BAND))
    lowest, highest = rows[0], rows[-1]
    found = []
    with rasterio.open(GRID) as grid:
        for r, c in blocks:
            window = Window(c * BLOCK, r * BLOCK, BLOCK, BLOCK).intersection(
                Window(0, 0, grid.width, grid.height)
            )
            data = grid.read(1, window=window)
            y, x = np.nonzero(data > 0)
            y_all = y + r * BLOCK
            keep = (y_all >= lowest) & (y_all <= highest)
            found.append((y_all[keep], x[keep] + c * BLOCK, data[y[keep], x[keep]]))
    row, column, people = (np.concatenate(v) for v in zip(*found))
    del found
    if not len(row):
        return None
    across = np.floor(tile_column(row + 0.5, column + 0.5)).astype(np.int64).clip(0, 2**LEAF - 1)
    tile = tiles_down[row] * 2**LEAF + across
    order = np.argsort((tile - tile.min()) << 40 | (row - lowest) << 20 | column)
    tile, row, column, people = tile[order], row[order], column[order], people[order]
    # Round the running total, not each square, so that no people are lost to rounding.
    stored = np.diff(np.rint(np.cumsum(people) * UNIT).astype(np.int64), prepend=0)
    place = np.load(WORK / "countries.npy", mmap_mode="r")[row // 10, column // 10]
    before, after = np.bincount(place, people, 400), np.bincount(place, stored, 400) / UNIT
    kept = stored > 0
    tile, row, column, stored = tile[kept], row[kept], column[kept], stored[kept]
    if len(tile):
        sizes = []
        with open(WORK / f"{first_row}.bin", "wb") as f:
            for data in encode_tiles(tile, row, column, stored):
                f.write(data)
                sizes.append(len(data))
        keys, at = np.unique(tile, return_inverse=True)
        totals = np.bincount(at, stored).astype(np.int64)
        np.save(WORK / f"{first_row}.npy", np.column_stack([keys, totals, sizes]))
    return before, after, len(stored)


def tile_ids(keys):
    return [zxy_to_tileid(LEAF, k % 2**LEAF, k >> LEAF) for k in keys.tolist()]


def save_group(folder, number, group):
    """group: rows of (tile id, tile key, band, position, size) in id order."""
    files = {int(b): open(WORK / f"{b}.bin", "rb") for b in np.unique(group[:, 2])}

    def tiles():
        for band, position, size in group[:, 2:].tolist():
            files[band].seek(position)
            yield files[band].read(size)

    key = group[:, 1]
    about = {"attribution": "GHS-POP R2023A, European Commission, Joint Research Centre"}
    return write_file(
        folder, number, key % 2**LEAF, key >> LEAF, group[:, 0], tiles(), TileType.UNKNOWN, about
    )


def main():
    start = time.time()
    clock = lambda text: print(f"{time.time() - start:4.0f} s  {text}", flush=True)
    outlines = download()
    shutil.rmtree(WORK, ignore_errors=True)
    WORK.mkdir(parents=True)
    names = draw_countries(outlines)
    clock(f"{len(names) - 1} countries and territories drawn")

    busy, tiles_down = find_people()
    clock(f"{sum(map(len, busy)):,} blocks of the grid may have people")
    jobs = []
    for first in range(0, 2**LEAF, BAND):
        rows = np.flatnonzero((tiles_down >= first) & (tiles_down < first + BAND))
        if len(rows):
            span = range(rows[0] // BLOCK, rows[-1] // BLOCK + 1)
            blocks = [(r, c) for r in span for c in busy[r]]
            if blocks:
                jobs.append((first, tiles_down, blocks))
    jobs.sort(key=lambda job: -len(job[2]))  # Longest first keeps every worker busy to the end.
    before, after, squares = np.zeros(400), np.zeros(400), 0
    with ProcessPoolExecutor(WORKERS) as pool:
        for result in pool.map(pack_band, *zip(*jobs)):
            if result:
                before, after, squares = before + result[0], after + result[1], squares + result[2]
    clock(f"{squares:,} squares packed, {after.sum():,.1f} of {before.sum():,.1f} people")

    off = np.abs(after - before)
    wrong = [names[i] for i in np.flatnonzero(off > np.maximum(1, before * 0.001))]
    assert not wrong, f"countries that do not match the grid: {wrong}"
    biggest = ", ".join(f"{names[i]} {before[i] / 1e6:,.1f}M" for i in np.argsort(-before)[:6])
    clock(f"every country matches the grid; most people: {biggest}")

    bands = []
    for path in WORK.glob("*.npy"):
        if path.stem.isdigit():
            saved = np.load(path)
            position = np.cumsum(saved[:, 2]) - saved[:, 2]
            band = np.full(len(saved), int(path.stem))
            bands.append(np.column_stack([saved[:, :2], band, position, saved[:, 2]]))
    keys, totals, *_ = tiles = np.concatenate(bands).T
    with ProcessPoolExecutor(WORKERS) as pool:
        ids = np.concatenate(list(pool.map(tile_ids, np.array_split(keys, 64))))
    order = np.argsort(ids)
    table = np.column_stack([ids, keys, *tiles[2:]])[order]

    folder = SITE_DATA / "world"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    filled = np.cumsum(table[:, 4])
    count = math.ceil(filled[-1] / (MAX_FILE * 0.9))
    groups = np.split(table, np.searchsorted(filled, filled[-1] * np.arange(1, count) / count))
    with ProcessPoolExecutor(2) as pool:
        written = pool.map(save_group, [folder] * count, range(1, count + 1), groups)
        file_names, sizes = zip(*written)
    clock(f"{len(table):,} tiles written")

    tx, ty = keys % 2**LEAF, keys >> LEAF
    shift = LEAF - PART_ZOOM
    part, parts, saved = (ty >> shift) * 2**PART_ZOOM + (tx >> shift), [], 0
    for p in np.unique(part):
        mine = part == p
        data, people = encode_totals(tx[mine], ty[mine], totals[mine] / UNIT, UNIT)
        x, y = int(p) % 2**PART_ZOOM, int(p) >> PART_ZOOM
        name = f"totals-{x}-{y}.{hashlib.sha256(data).hexdigest()[:HASH]}.bin"
        (folder / name).write_bytes(data)
        parts.append({"file": name, "x": x, "y": y})
        saved += people
    assert abs(saved - after.sum()) < 0.01, "the totals do not add up"
    every = "".join([*(p["file"] for p in parts), *file_names])
    manifest = {
        "version": hashlib.sha256(every.encode()).hexdigest()[:HASH],
        "format": "cells",
        "totalsZoom": PART_ZOOM,
        "totals": parts,
        "tiles": [
            {"file": n, "firstId": int(g[0, 0]), "lastId": int(g[-1, 0])}
            for n, g in zip(file_names, groups)
        ],
    }
    (folder / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    sizes = np.concatenate(sizes) / 1000
    q = np.percentile(sizes, [50, 95, 100])
    clock(f"tile kB median {q[0]:.1f}, 95th {q[1]:.0f}, largest {q[2]:.0f}")
    print(f"busiest tile: {totals.max() / UNIT:,.0f} people")
    whole = lambda pattern: sum(f.stat().st_size for f in folder.glob(pattern)) / 1e6
    biggest = max(f.stat().st_size for f in folder.glob("totals*")) / 1e3
    print(f"tiles {whole('tiles*'):.0f} MB in {count} files")
    print(f"totals {whole('totals*'):.2f} MB in {len(parts)} files, largest {biggest:.0f} kB")


if __name__ == "__main__":
    main()
