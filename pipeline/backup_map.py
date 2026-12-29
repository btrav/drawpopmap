"""Write the simple map that stands in when the background map service is down.

Usage: python pipeline/backup_map.py      (after borders.py, about a minute)

Writes public/backup-map.bin: land, lakes, borders and names, from Natural Earth. src/backup.ts reads it.
Corners are whole numbers of STEP degrees, each as the difference from the one before.
"""

import gzip
import json
import urllib.request

import numpy as np
import pyogrio
import shapely

from borders import RAW, SOURCE
from common import ROOT
from pick import NAMES
from regions import read_regions

OUT = ROOT / "public" / "backup-map.bin"
STEP = 0.01  # Degrees, about a kilometer: enough up to the zoom where a big city fills a phone.
DETAIL = 0.05  # How far a line may be off, in degrees.
SMALLEST = 0.002  # Leave out islands and lakes under about 25 square kilometers, in square degrees.
LAKE_RANK = 4  # Lakes that matter less than this are left out.
CITY_ZOOM = 6.5  # And cities that would only show when zoomed in further than this.
FILES = ["ne_10m_lakes.geojson", "ne_10m_populated_places_simple.geojson"]


def read(name, columns):
    path = RAW / name
    if not path.exists():
        urllib.request.urlretrieve(SOURCE + name, path)
    return pyogrio.read_dataframe(path, columns=columns)


def read_areas():
    """Every region and unsplit country: its name if it is a region, its country, and its shape."""
    names, owners, shapes = [], [], []
    regions = read_regions(RAW / "ne10r.json")
    for country, (named, drawn) in regions.items():
        names += named
        owners += [country] * len(named)
        shapes += drawn
    rows = pyogrio.read_dataframe(RAW / "ne10r.json", columns=["adm0_a3", "name"])
    for country, group in rows[~rows.adm0_a3.isin(regions)].groupby("adm0_a3"):
        parts = shapely.make_valid(group.geometry.values)
        states = country == "USA"
        names += list(group.name) if states else [None]
        owners += [country] * (len(group) if states else 1)
        shapes += list(parts) if states else [shapely.union_all(parts)]
    countries = pyogrio.read_dataframe(RAW / "ne10c.json", columns=["ADM0_A3"])
    whole = countries[~countries.ADM0_A3.isin(rows.adm0_a3)]
    names += [None] * len(whole)
    return names, [*owners, *whole.ADM0_A3], np.array([*shapes, *shapely.make_valid(whole.geometry.values)])


def rings_of(shape):
    """The rings of a shape, on whole steps, for each part that is big enough or its biggest."""
    parts = [p for p in shapely.get_parts(shape) if p.geom_type == "Polygon"]
    most = max((p.area for p in parts), default=0)
    for part in parts:
        if part.area >= min(SMALLEST, most):
            yield [np.rint(shapely.get_coordinates(r) / STEP).astype(int) for r in shapely.get_rings(part)]


def share_lines(shapes, owners):
    """The lines between countries and the lines between regions."""
    sides = {}
    for shape, owner in zip(shapes, owners):
        for rings in rings_of(shape):
            for ring in rings:
                for a, b in zip(ring.tolist(), ring[1:].tolist()):
                    if a != b:
                        sides.setdefault((min(a, b)[0], min(a, b)[1], *max(a, b)), []).append(owner)
    groups = {True: [], False: []}
    for (ax, ay, bx, by), both in sides.items():
        if len(both) > 1:
            groups[len(set(both)) > 1].append(((ax, ay), (bx, by)))
    return [
        [shapely.get_coordinates(line).astype(int) for line in shapely.get_parts(shapely.line_merge(shapely.multilinestrings([lines]))[0:1])]
        for lines in (groups[True], groups[False])
    ]


def pack(line):
    """Corners as differences, without repeats."""
    line = line[np.r_[True, np.any(np.diff(line, axis=0) != 0, axis=1)]]
    return np.diff(line, axis=0, prepend=[[0, 0]]).ravel().tolist()


def spot(shape):
    """Where to write a region's name."""
    parts = shapely.get_parts(shape)
    x, y = shapely.get_coordinates(shapely.point_on_surface(parts[np.argmax(shapely.area(parts))]))[0]
    return round(x, 2), round(y, 2)


def main():
    names, owners, shapes = read_areas()
    shapes = shapely.coverage_simplify(shapes, DETAIL)
    land = shapely.union_all(shapely.make_valid(shapes), grid_size=STEP)
    borders, inner = share_lines(shapes, owners)
    lakes = read(FILES[0], ["scalerank"])
    water = shapely.simplify(shapely.make_valid(lakes[lakes.scalerank <= LAKE_RANK].geometry.values), DETAIL)

    countries = pyogrio.read_dataframe(RAW / "ne10c.json", columns=["ADM0_A3", "NAME_EN", "MIN_LABEL", "LABEL_X", "LABEL_Y"])
    cities = read(FILES[1], ["name", "min_zoom", "pop_max", "adm0cap"])
    cities = cities[cities.min_zoom <= CITY_ZOOM].sort_values("pop_max", ascending=False)
    content = {
        "step": STEP,
        "land": [[pack(r) for r in rings] for rings in rings_of(land)],
        "lakes": [[pack(r) for r in rings] for shape in water for rings in rings_of(shape)],
        "borders": [pack(line) for line in borders],
        "regionBorders": [pack(line) for line in inner],
        # Names are [name, longitude, latitude, the zoom they show from].
        "countries": [
            [NAMES.get(r.ADM0_A3, r.NAME_EN), round(r.LABEL_X, 2), round(r.LABEL_Y, 2), round(r.MIN_LABEL, 1)]
            for r in countries.sort_values("MIN_LABEL").itertuples()
        ],
        "regions": [
            # Bigger regions are named from further away.
            [name, *spot(shape), round(float(np.clip(5.5 - np.log2(max(shape.area, 0.01)) / 2, 3, 8)), 1)]
            for name, shape in sorted(zip(names, shapes), key=lambda pair: -pair[1].area)
            if name
        ],
        "cities": [
            [r.name, round(r.geometry.x, 2), round(r.geometry.y, 2), r.min_zoom, *([1] if r.adm0cap else [])]
            for r in cities.itertuples(index=False)
        ],
    }
    OUT.write_bytes(gzip.compress(json.dumps(content, ensure_ascii=False, separators=(",", ":")).encode(), 9, mtime=0))
    print(f"{OUT.stat().st_size / 1000:.0f} kB:", ", ".join(f"{len(v)} {k}" for k, v in content.items() if k != "step"))
    for key, value in content.items():
        print(f"  {key}: {len(gzip.compress(json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode(), 9)) / 1000:.0f} kB")


if __name__ == "__main__":
    main()
