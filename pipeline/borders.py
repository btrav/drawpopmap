"""Count the people in every country and region of the world grid.

Usage: python pipeline/borders.py      (after world.py, about 5 minutes)

The borders are from Natural Earth, 1:10 million, which draws who is in control of a place. They
can be a kilometer or more off, above all along coasts. So everyone in the grid is counted in the
region they are in, or in the nearest one. That way each person is in one region, and nobody is lost.

The US is left out, as it is from the grid. Its states have official counts. See pick.py.

Writes data/prepared/regions.csv: the people in each region of Natural Earth, by its code.
"""

import csv
import time
import urllib.request
import warnings
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pyogrio
import rasterio
import shapely
from rasterio.features import rasterize

from common import DATA
from world import BLOCK, CELL, GRID, NORTH, WEST, WORK, find_people, project, read_people

SOURCE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/"
FILES = {"ne10c.json": "ne_10m_admin_0_countries.geojson", "ne10r.json": "ne_10m_admin_1_states_provinces.geojson"}
RAW = DATA / "borders"
PEOPLE = DATA / "prepared" / "regions.csv"
US = ["USA", "PRI"]
# Rocks, ice, and slivers that no one lives in or that no one would look for.
SKIPPED = ["ATA", "ATC", "BJN", "CLP", "CSI", "KAS", "PGA", "SCR", "SER", "SPI", "UMI"]
SPLIT = 0.05  # Add points along borders at least this often, in degrees: straight lines bend on the grid.


def download():
    RAW.mkdir(parents=True, exist_ok=True)
    for name, source in FILES.items():
        if not (RAW / name).exists():
            urllib.request.urlretrieve(SOURCE + source, RAW / name)


def read_places():
    """The regions, and the countries that have none: codes and shapes."""
    countries = pyogrio.read_dataframe(RAW / "ne10c.json", columns=["ADM0_A3", "NAME_EN"])
    regions = pyogrio.read_dataframe(RAW / "ne10r.json", columns=["adm1_code", "adm0_a3", "name_en"])
    whole = countries[~countries.ADM0_A3.isin(regions.adm0_a3)]
    codes = [*regions.adm1_code, *whole.ADM0_A3]
    owners = [*regions.adm0_a3, *whole.ADM0_A3]
    names = [*regions.name_en, *whole.NAME_EN]
    shapes = shapely.make_valid(np.array([*regions.geometry, *whole.geometry]))
    keep = ~np.isin(owners, US + SKIPPED)
    return [[v for v, k in zip(values, keep) if k] for values in (codes, owners, names)], shapes[keep]


def count_blocks(blocks):
    """People in each region, the number put in the nearest one, and the farthest any of them were."""
    warnings.filterwarnings("ignore")
    shapes = shapely.from_wkb(np.load(WORK / "regions.npy", allow_pickle=True))
    pieces, owner = shapely.get_parts(shapes, return_index=True)
    tree = shapely.STRtree(pieces)
    us = np.load(WORK / "us.npy", mmap_mode="r")
    border = np.load(WORK / "border.npy")
    border_block = border[:, :2].astype(np.int64) // BLOCK
    total, moved, farthest = np.zeros(len(shapes)), 0.0, 0.0
    with rasterio.open(GRID) as grid:
        for r, c in blocks:
            row, column, people = read_people(grid, r, c)
            keep = us[row // 10, column // 10] == 0
            extra = border[(border_block[:, 0] == r) & (border_block[:, 1] == c)]
            row = np.concatenate([row[keep], extra[:, 0].astype(np.int64)])
            column = np.concatenate([column[keep], extra[:, 1].astype(np.int64)])
            people = np.concatenate([people[keep], extra[:, 2]])
            if not len(row):
                continue
            left, top = WEST + c * BLOCK * CELL, NORTH - r * BLOCK * CELL
            frame = shapely.box(left, top - BLOCK * CELL, left + BLOCK * CELL, top)
            near = tree.query(frame, predicate="intersects")
            picture = np.zeros((BLOCK, BLOCK), np.uint16)
            if len(near):
                clipped = shapely.intersection(pieces[near], frame)
                drawn = [(s, i + 1) for i, s in enumerate(clipped) if not shapely.is_empty(s)]
                rasterize(drawn, out=picture, transform=rasterio.Affine(CELL, 0, left, 0, -CELL, top))
            found = picture[row - r * BLOCK, column - c * BLOCK].astype(np.int64)
            inside = found > 0
            np.add.at(total, owner[near[found[inside] - 1]] if len(near) else [], people[inside])
            if inside.all():
                continue
            x, y = WEST + (column[~inside] + 0.5) * CELL, NORTH - (row[~inside] + 0.5) * CELL
            (_, target), away = tree.query_nearest(shapely.points(x, y), return_distance=True, all_matches=False)
            np.add.at(total, owner[target], people[~inside])
            moved += people[~inside].sum()
            farthest = max(farthest, away.max())
    return total, moved, farthest


def main():
    start = time.time()
    clock = lambda text: print(f"{time.time() - start:4.0f} s  {text}", flush=True)
    download()
    (codes, owners, names), shapes = read_places()
    flat = shapely.make_valid(shapely.transform(shapely.segmentize(shapes, SPLIT), project))
    np.save(WORK / "regions.npy", shapely.to_wkb(flat))
    clock(f"{len(codes):,} regions drawn")
    busy, _ = find_people()
    blocks = [(r, c) for r, columns in enumerate(busy) for c in columns]
    total, moved, farthest = np.zeros(len(codes)), 0.0, 0.0
    parts = [blocks[i : i + 200] for i in range(0, len(blocks), 200)]
    with ProcessPoolExecutor(4) as pool:
        for people, more, far in pool.map(count_blocks, parts):
            total, moved, farthest = total + people, moved + more, max(farthest, far)
    clock(f"{total.sum():,.1f} people; {moved:,.0f} went to the nearest region, at most {farthest / 1000:.0f} km away")
    with open(PEOPLE, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["code", "country", "name", "people"])
        writer.writerows(zip(codes, owners, names, np.round(total, 1)))


if __name__ == "__main__":
    main()
