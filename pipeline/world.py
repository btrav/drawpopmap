"""Turn the GHS-POP world population grid into the files that the website reads.

Usage: python pipeline/world.py      (needs 6 GB of disk to download, and about 5 minutes)

GHS-POP R2023A, from the European Commission's Joint Research Centre, estimates how many
people live in every 100 m square of the world in 2020. It is on the Mollweide projection, where
each row of squares follows a line of latitude and every square covers the same area.

The US is left out, because its own blocks are counted instead. See split_border.

Writes to public/data/world/:
  manifest.json              names the other files, as for the US, plus "format": "cells" and
                             where in the world there is anything to count
  totals-<x>-<y>.<hash>.bin  tenths of people in each tile, one file per zoom 3 tile of the world
  tiles-<n>.<hash>.pmtiles   the peopled squares in each tile, see encode_tiles
"""

import base64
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

from common import DATA, LEAF, SITE_DATA, STATES
from package import HASH, MAX_FILE, encode_totals, write_file

SOURCE = (
    "https://jrc-ghsl.s3.eu-central-1.amazonaws.com/ghs-pop/r2023a/54009/100m/2020/"
    "GHS_POP_E2020_GLOBE_R2023A_54009_100_V1_0.tif"
)
SOURCE_SHA256 = "28b42908818242fdc0bd690f8a6febce454b3c02765389ff7a4ddd0c21aa9d3b"
OUTLINES = "https://registry.npmjs.org/world-atlas/-/world-atlas-2.0.2.tgz"  # Natural Earth.
PEOPLE = 7_840_952_947  # In the whole grid.
US_OUTLINE = "https://www2.census.gov/geo/tiger/TIGER2020/STATE/tl_2020_us_state.zip"
US_OUTLINE_SHA256 = "b22aca04fa63faadad6998dbd7c33aa0c612d8f92394d8df097a4f0e6507a97f"
RAW = DATA / "world"
GRID = RAW / "ghs_pop_2020_100m.tif"
WORK = DATA / "prepared" / "world"

CELL = 100  # Metres along each side of a square.
WEST, NORTH = -18_041_000, 9_000_000  # Corner of the grid.
RADIUS = 6_378_137
BLOCK = 512  # The file stores squares in blocks of this many rows and columns.
KM = rasterio.Affine(10 * CELL, 0, WEST, 0, -10 * CELL, NORTH)  # For 1 km pictures.
KM_SHAPE = (18_000, 36_082)
UNIT = 10  # People are stored in tenths.
BAND = 8  # Rows of tiles to work on at once.
PART_ZOOM = 3
INDEX_ZOOM = 8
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


def project(points):
    """Longitudes and latitudes to metres on the Mollweide projection."""
    lat = np.radians(np.clip(points[:, 1], -89.9, 89.9))
    theta = lat.copy()
    for _ in range(30):
        theta -= (2 * theta + np.sin(2 * theta) - math.pi * np.sin(lat)) / (
            2 + 2 * np.cos(2 * theta)
        )
    x = 2 * math.sqrt(2) / math.pi * RADIUS * np.radians(points[:, 0]) * np.cos(theta)
    return np.column_stack([x, math.sqrt(2) * RADIUS * np.sin(theta)])


def fetch(url, path, sha256):
    if path.exists():
        return
    part = path.with_suffix(".part")
    subprocess.run(["curl", "-fL", "--retry", "5", "-C", "-", "-o", part, url], check=True)
    with open(part, "rb") as f:
        assert hashlib.file_digest(f, "sha256").hexdigest() == sha256, f"{url} has changed"
    part.rename(path)


def download():
    RAW.mkdir(parents=True, exist_ok=True)
    fetch(SOURCE, GRID, SOURCE_SHA256)
    fetch(US_OUTLINE, RAW / "tl_2020_us_state.zip", US_OUTLINE_SHA256)
    outlines = RAW / "countries-10m.json"
    if not outlines.exists():
        archive, _ = urllib.request.urlretrieve(OUTLINES)
        with tarfile.open(archive) as tar:
            outlines.write_bytes(tar.extractfile("package/countries-10m.json").read())
    return outlines


def split_at_180(shape):
    """Repair an outline that runs over the 180° line, where longitude jumps from one side to the other."""

    def unwrap(ring):
        lng, lat = np.asarray(ring.coords).T
        return np.column_stack([np.unwrap(lng, period=360), lat])

    pieces = []
    for part in shapely.get_parts(shape):
        whole = shapely.make_valid(shapely.Polygon(unwrap(part.exterior), [unwrap(r) for r in part.interiors]))
        for turn in (-360, 0, 360):
            moved = shapely.transform(whole, lambda points: points + [turn, 0])
            pieces.append(shapely.intersection(moved, shapely.box(-180, -90, 180, 90)))
    return shapely.union_all(pieces)


def read_countries(outlines):
    info, _, shapes, fields = pyogrio.raw.read(outlines, layer="countries")
    names = fields[list(info["fields"]).index("name")]
    return [*map(str, names)], [split_at_180(s) for s in shapely.from_wkb(shapes)]


def draw_countries(outlines):
    """A 1 km picture of which country each place is in, only used for totals by country."""
    names, lng_lat = read_countries(outlines)

    flat = shapely.transform(lng_lat, project)
    shapes = [(s, i + 1) for i, s in enumerate(flat)]
    np.save(WORK / "countries.npy", rasterize(shapes, KM_SHAPE, transform=KM, dtype="uint16"))
    return ["(coast and sea)", *names]


def draw_us():
    """Save a 1 km picture of the US: 0 outside, 1 inside, 2 close to the edge.

    This is the outline of the 50 states and DC from the same edition as the blocks, including
    their waters, so it holds every block. Puerto Rico and other territories stay in the grid.
    """
    path = f"/vsizip/{RAW / 'tl_2020_us_state.zip'}"
    _, _, shapes, (codes,) = pyogrio.raw.read(path, columns=["STATEFP"])
    states = shapely.from_wkb(shapes)[np.isin(codes.astype(str), list(STATES))]
    assert len(states) == len(STATES)
    # A long straight edge on the map is a curve on this projection, so add points along it.
    us = shapely.transform(shapely.segmentize(shapely.union_all(states), 0.01), project)
    us = shapely.make_valid(us)
    picture = rasterize([(us, 1)], KM_SHAPE, transform=KM, dtype="uint8")
    edge = rasterize([(us.boundary, 1)], KM_SHAPE, transform=KM, dtype="uint8", all_touched=True)
    for y, x in np.argwhere(edge):
        picture[max(0, y - 1) : y + 2, max(0, x - 1) : x + 2] = 2
    np.save(WORK / "us.npy", picture)
    return us


def read_people(grid, r, c):
    """The row, column and people of each peopled square in a block of the grid."""
    window = Window(c * BLOCK, r * BLOCK, BLOCK, BLOCK)
    data = grid.read(1, window=window.intersection(Window(0, 0, grid.width, grid.height)))
    y, x = np.nonzero(data > 0)
    return y + r * BLOCK, x + c * BLOCK, data[y, x]


def read_near_us(blocks):
    """Peopled squares close to the edge of the US, and the number of people well inside it."""
    picture = np.load(WORK / "us.npy", mmap_mode="r")
    found, inside = [], 0
    with rasterio.open(GRID) as grid:
        for r, c in blocks:
            row, column, people = read_people(grid, r, c)
            place = picture[row // 10, column // 10]
            inside += people[place == 1].sum()
            near = place == 2
            found.append(np.column_stack([row[near], column[near], people[near]]))
    return np.concatenate(found), inside


def squares(row, column):
    x, y = WEST + column * CELL, NORTH - row * CELL
    return shapely.box(x, y - CELL, x + CELL, y)


def split_border(us, busy):
    """Save the squares near the edge of the US that are outside it, and who lives in them.

    A square across the edge keeps only its share of area outside. Those people move to the
    nearest peopled square that is fully outside, usually next door. That way a shape that
    stays inside the US never picks up anyone from the grid.
    """
    picture = np.load(WORK / "us.npy", mmap_mode="r")
    span = BLOCK // 10 + 2
    blocks = [
        (r, c)
        for r, columns in enumerate(busy)
        for c in columns
        if picture[r * BLOCK // 10 :, c * BLOCK // 10 :][:span, :span].any()
    ]
    with ProcessPoolExecutor(WORKERS) as pool:
        parts = list(pool.map(read_near_us, [blocks[i::16] for i in range(16)]))
    near = np.concatenate([p[0] for p in parts])
    removed = sum(p[1] for p in parts)
    shape = squares(near[:, 0], near[:, 1])
    shapely.prepare(us)
    touches = shapely.intersects(us, shape)
    within = shapely.contains(us, shape)
    out, across = near[~touches], np.flatnonzero(touches & ~within)
    # Cut the outline into 20 km pieces first: measuring against all of it is slow.
    share = np.zeros(len(across))
    piece = near[across, :2] // 200
    for p in np.unique(piece, axis=0):
        mine = np.flatnonzero((piece == p).all(axis=1))
        x, y = WEST + p[1] * 200 * CELL, NORTH - p[0] * 200 * CELL
        nearby = shapely.clip_by_rect(us, x - 1, y - 200 * CELL - 1, x + 200 * CELL + 1, y + 1)
        nearby = shapely.make_valid(nearby)
        share[mine] = 1 - shapely.area(shapely.intersection(shape[across[mine]], nearby)) / CELL**2
    moved = near[across, 2] * share.clip(0, 1)
    centers = shapely.centroid(squares(out[:, 0], out[:, 1]))
    (which, target), distance = shapely.STRtree(centers).query_nearest(
        shapely.centroid(shape[across]), return_distance=True, all_matches=False
    )
    far = distance > 2000
    assert len(which) == len(across)
    np.add.at(out[:, 2], target[~far], moved[which[~far]])
    lost = moved[which[far]].sum()  # Nobody else lives across the border here.
    np.save(WORK / "border.npy", out)
    removed += near[:, 2].sum() - out[:, 2].sum()
    return removed, len(across), moved.sum() - lost, lost, distance[~far]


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
    us = np.load(WORK / "us.npy", mmap_mode="r")
    found = []
    with rasterio.open(GRID) as grid:
        for r, c in blocks:
            row, column, people = read_people(grid, r, c)
            keep = (row >= lowest) & (row <= highest) & (us[row // 10, column // 10] == 0)
            found.append((row[keep], column[keep], people[keep]))
    border = np.load(WORK / "border.npy")
    border = border[(border[:, 0] >= lowest) & (border[:, 0] <= highest)]
    found.append((border[:, 0].astype(np.int64), border[:, 1].astype(np.int64), border[:, 2]))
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
    removed, across, moved, lost, steps = split_border(draw_us(), busy)
    clock(
        f"{removed:,.0f} people left out, nearly all in the US; {across:,} squares cross its edge, and "
        f"{moved:,.0f} people in them moved out, typically {np.median(steps):.0f} m and at most "
        f"{steps.max():.0f} m; {lost:.1f} dropped for having no neighbors to join"
    )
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
    assert abs(after.sum() + removed - PEOPLE) < 10, "people went missing"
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
    peopled = np.zeros(4**INDEX_ZOOM, bool)  # One bit for each tile of the world, row by row.
    down = LEAF - INDEX_ZOOM
    peopled[(ty >> down) * 2**INDEX_ZOOM + (tx >> down)] = True
    index = zlib.compress(np.packbits(peopled, bitorder="little").tobytes(), 9)
    every = "".join([*(p["file"] for p in parts), *file_names])
    manifest = {
        "version": hashlib.sha256(every.encode()).hexdigest()[:HASH],
        "format": "cells",
        "indexZoom": INDEX_ZOOM,
        "index": base64.b64encode(index).decode(),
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
