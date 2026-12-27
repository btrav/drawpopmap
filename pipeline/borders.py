"""Count the people in every country and region of the world grid.

Usage: python pipeline/borders.py      (after world.py, about 10 minutes, and more the first time)

The borders are from Natural Earth, 1:10 million, which draws who is in control of a place. They
can be a kilometer or more off, above all along coasts. So everyone in the grid is counted in the
country they are in, or in the nearest one. That way each person is in one country, and nobody is lost.
Then they are counted in one of its regions, by more exact borders. See regions.py and units.py.

The US is left out, as it is from the grid. Its states have official counts. See pick.py.

Writes data/prepared/regions.csv: the people in each country and region. Countries that are
left whole, and leftovers, have no region.
"""

import csv
import sys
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
from regions import read_regions
from units import match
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


def read_countries():
    """Codes and shapes of the countries. The shapes are in the parts that their regions make."""
    countries = pyogrio.read_dataframe(RAW / "ne10c.json", columns=["ADM0_A3"])
    regions = pyogrio.read_dataframe(RAW / "ne10r.json", columns=["adm0_a3"])
    whole = countries[~countries.ADM0_A3.isin(regions.adm0_a3)]
    codes = np.array([*regions.adm0_a3, *whole.ADM0_A3])
    shapes = shapely.make_valid(np.array([*regions.geometry, *whole.geometry]))
    keep = ~np.isin(codes, US + SKIPPED)
    return codes[keep], shapes[keep]


def match_one(job):
    country, names, shapes = job
    return match(country, names, shapes)


def flatten(shapes):
    """Put shapes on the grid's projection."""
    return shapely.make_valid(shapely.transform(shapely.segmentize(shapes, SPLIT), project))


def draw(pieces, near, frame, left, top):
    """The number in `near` of what covers each square, plus one. Later pieces go over earlier ones."""
    picture = np.zeros((BLOCK, BLOCK), np.uint16)
    if len(near):
        clipped = shapely.clip_by_rect(pieces[near], *frame)
        drawn = [(s, i + 1) for i, s in enumerate(clipped) if not shapely.is_empty(s)]
        if drawn:
            rasterize(drawn, out=picture, transform=rasterio.Affine(CELL, 0, left, 0, -CELL, top))
    return picture


def load(name):
    """Parts of shapes that were saved, and which shape each belongs to."""
    return shapely.get_parts(shapely.from_wkb(np.load(WORK / f"{name}.npy", allow_pickle=True)), return_index=True)


def count_blocks(blocks):
    """People in each country and region, the number put in the nearest country, and the farthest any were.

    Regions are numbered as in regions-of.npy. The first numbers are for countries that are left whole.
    """
    warnings.filterwarnings("ignore")
    pieces, owner = load("countries")
    owner = np.load(WORK / "countries-of.npy")[owner]
    tree = shapely.STRtree(pieces)
    units, unit_owner = load("units")
    region_of, country_of = np.load(WORK / "regions-of.npy")
    region, unit_country = region_of[unit_owner], country_of[unit_owner]
    unit_tree = shapely.STRtree(units)
    trees = {}  # For looking in one country.
    us = np.load(WORK / "us.npy", mmap_mode="r")
    border = np.load(WORK / "border.npy")
    border_block = border[:, :2].astype(np.int64) // BLOCK
    total, moved, farthest = np.zeros(max(region.max(), owner.max()) + 1), 0.0, 0.0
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
            frame = left, top - BLOCK * CELL, left + BLOCK * CELL, top
            x, y = WEST + (column + 0.5) * CELL, NORTH - (row + 0.5) * CELL

            near = tree.query(shapely.box(*frame), predicate="intersects")
            found = draw(pieces, near, frame, left, top)[row - r * BLOCK, column - c * BLOCK].astype(np.int64)
            country = np.full(len(row), -1)
            country[found > 0] = owner[near[found[found > 0] - 1]] if len(near) else -1
            lost = country < 0
            if lost.any():
                points = shapely.points(x[lost], y[lost])
                (_, target), away = tree.query_nearest(points, return_distance=True, all_matches=False)
                country[lost] = owner[target]
                moved += people[lost].sum()
                farthest = max(farthest, away.max())

            near = np.sort(unit_tree.query(shapely.box(*frame), predicate="intersects"))
            found = draw(units, near, frame, left, top)[row - r * BLOCK, column - c * BLOCK].astype(np.int64)
            place = np.full(len(row), -1)
            if len(near):
                unit = near[found - 1]
                fits = (found > 0) & (unit_country[unit] == country)
                place[fits] = region[unit[fits]]
            for code in np.unique(country[place < 0]):
                lost = (place < 0) & (country == code)
                if code not in trees:
                    mine = np.flatnonzero(unit_country == code)
                    trees[code] = mine, shapely.STRtree(units[mine])
                mine, only = trees[code]
                if len(mine):
                    target = only.query_nearest(shapely.points(x[lost], y[lost]), all_matches=False)[1]
                    place[lost] = region[mine[target]]
                else:
                    place[lost] = code
            np.add.at(total, place, people)
    return total, moved, farthest


def main():
    start = time.time()
    clock = lambda text: print(f"{time.time() - start:4.0f} s  {text}", flush=True)
    download()
    codes, shapes = read_countries()
    countries = sorted(set(codes.tolist()))
    np.save(WORK / "countries.npy", shapely.to_wkb(flatten(shapes)))
    np.save(WORK / "countries-of.npy", np.searchsorted(countries, codes))
    rows = [(code, "") for code in countries]
    units, region_of, country_of = [], [], []
    split = [(code, *found) for code, found in read_regions(RAW / "ne10r.json").items() if code in countries]
    with ProcessPoolExecutor(4) as pool:
        for (code, names, _), (mine, owner) in zip(split, pool.map(match_one, split)):
            units.append(flatten(np.array(mine)))
            region_of += [len(rows) + o for o in owner]
            country_of += [countries.index(code)] * len(owner)
            rows += [(code, name or "") for name in names]
    np.save(WORK / "units.npy", shapely.to_wkb(np.concatenate(units)))
    np.save(WORK / "regions-of.npy", [region_of, country_of])
    clock(f"{len(countries)} countries and {len(rows) - len(countries):,} regions drawn")
    if "--draw" in sys.argv:
        return
    busy, _ = find_people()
    blocks = [(r, c) for r, columns in enumerate(busy) for c in columns]
    total, moved, farthest = np.zeros(len(rows)), 0.0, 0.0
    parts = [blocks[i : i + 100] for i in range(0, len(blocks), 100)]
    with ProcessPoolExecutor(4) as pool:
        for people, more, far in pool.map(count_blocks, parts):
            total[: len(people)] += people
            moved, farthest = moved + more, max(farthest, far)
    clock(f"{total.sum():,.1f} people; {moved:,.0f} went to the nearest country, at most {farthest / 1000:.0f} km away")
    with open(PEOPLE, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["country", "region", "people"])
        writer.writerows((*row, people) for row, people in zip(rows, np.round(total, 1)) if people)


if __name__ == "__main__":
    main()
