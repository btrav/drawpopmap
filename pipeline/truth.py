"""Make random lassos and count each one the slow, exact way.

Usage: python pipeline/truth.py 08 --count 300     (or "us" for the whole country)

Run prepare.py first. What it saved is only used to choose where to draw. The counts use
the original block shapes, without snapping, tiles or stored totals, and share only the
reading and water removal steps with the real pipeline.
Writes data/out/<name>_truth.json.
"""

import argparse
import json
from concurrent.futures import ProcessPoolExecutor
from itertools import repeat

import numpy as np
import shapely

from common import DATA, GRID_BITS, TILE_SIZE, expand
from package import load_pieces
from prepare import WORKERS, load_blocks, remove_water, to_grid, valid_polygons

GROUND_M = 40_075_017 / 2**GRID_BITS  # Metres per grid unit at the equator.

# For the whole country, also draw around these: name, longitude, latitude, radius in km, and
# for long narrow shapes the width as a share of the length and the direction in degrees.
PLACES = [
    ("New York to Washington", -75.5, 39.85, 200, 0.2, 48),
    ("Four Corners", -109.045, 36.999, 60, 1, 0),
    ("Four Corners", -109.045, 36.999, 250, 1, 0),
    ("1,000 km wide, Midwest", -89, 40, 500, 1, 0),
    ("1,000 km wide, East", -79, 38, 500, 1, 0),
    ("Kansas City", -94.6, 39.1, 25, 1, 0),
    ("Lake Tahoe", -120, 39.1, 30, 1, 0),
    ("Manhattan", -73.98, 40.76, 3, 1, 0),
    ("Chicago", -87.68, 41.88, 10, 1, 0),
    ("Los Angeles", -118.3, 34.05, 15, 1, 0),
    ("San Francisco", -122.43, 37.77, 5, 1, 0),
    ("Miami coast", -80.15, 25.8, 10, 1, 0),
    ("Outer Banks", -75.7, 35.9, 40, 1, 0),
    ("Louisiana coast", -90.3, 29.4, 50, 1, 0),
    ("Puget Sound", -122.5, 47.6, 30, 1, 0),
    ("Washington, DC", -77.02, 38.9, 8, 1, 0),
    ("Nebraska Sandhills", -101.5, 42.1, 60, 1, 0),
    ("West Texas", -103.5, 30.6, 80, 1, 0),
    ("Honolulu", -157.86, 21.31, 6, 1, 0),
    ("Hawaii, all islands", -157.5, 20.6, 200, 1, 0),
    ("Anchorage", -149.85, 61.18, 15, 1, 0),
    ("Aleutians, east of 180", -176.6, 51.9, 60, 1, 0),
    ("Aleutians, west of 180", 174.1, 52.75, 60, 1, 0),
]
PER_PLACE = 5


def lasso(rng, center, radius, corners, narrow=1, heading=0):
    """A wobbly closed loop, like one drawn by hand. Never crosses itself."""
    angle = np.sort(rng.uniform(0, 2 * np.pi, corners))
    wobble = sum(
        rng.uniform(0, 0.25) * np.sin(k * angle + rng.uniform(0, 2 * np.pi)) for k in (2, 3, 5)
    )
    r = radius * np.clip(1 + wobble, 0.2, None)
    along, across = r * np.cos(angle), r * np.sin(angle) * narrow
    turn = np.radians(-heading)  # The grid's y points down.
    return np.column_stack(
        [
            center[0] + along * np.cos(turn) - across * np.sin(turn),
            center[1] + along * np.sin(turn) + across * np.cos(turn),
        ]
    )


def draw_all(rng, name, count):
    """Returns [place, km, ring] for each lasso."""
    pieces, _ = load_pieces(expand([name]))
    tiles, at = np.unique(np.column_stack([pieces["x"], pieces["y"]]), axis=0, return_inverse=True)
    people = np.bincount(at, pieces["population"] * pieces["share"])
    drawn = []

    def add(place, center, km, **shape):
        squash = np.cosh(np.pi * (1 - 2 * center[1] / 2**GRID_BITS))
        corners = int(rng.integers(40, 400))
        ring = lasso(rng, center, km * 1000 / GROUND_M * squash, corners, **shape)
        assert shapely.Polygon(ring).is_valid
        drawn.append([place, km, ring])

    for i in range(count):
        km = float(np.exp(rng.uniform(np.log(0.2), np.log(250))))
        # Half start where most people live, half in any tile with people, which is mostly
        # empty country.
        tile = tiles[rng.choice(len(tiles), p=people / people.sum() if i % 2 else None)]
        add("", (tile + rng.uniform(size=2)) * TILE_SIZE, km)
    if name == "us":
        for place, lng, lat, km, narrow, heading in PLACES:
            center = to_grid(shapely.points([lng], [lat]))[0]
            for _ in range(PER_PLACE):
                add(place, (center.x, center.y), km, narrow=narrow, heading=heading)
    return drawn


def count_state(state, rings):
    """Exact [population, whole blocks only, every block touched] in one state, per ring."""
    geoid, pop, water, lonlat = load_blocks(state)
    shapes = shapely.polygons(rings)
    shapely.prepare(shapes)

    def touching(geoms):
        ring_i, block_i = shapely.STRtree(geoms).query(shapes, predicate="intersects")
        whole = shapely.contains_properly(shapes[ring_i], geoms[block_i])
        return ring_i, block_i, whole

    # Water only matters in blocks that a line cuts, and removing it is slow.
    _, block_i, whole = touching(valid_polygons(to_grid(lonlat)))
    cut = np.zeros(len(pop), bool)
    cut[block_i[~whole]] = True
    geoms, _ = remove_water(state, geoid, (water > 0) & cut, lonlat)
    geoms = valid_polygons(to_grid(geoms))

    ring_i, block_i, whole = touching(geoms)
    share = np.ones(len(ring_i))
    b, r = geoms[block_i[~whole]], shapes[ring_i[~whole]]
    share[~whole] = shapely.area(shapely.intersection(b, r)) / shapely.area(b)
    people = pop[block_i]
    return np.stack([np.bincount(ring_i, w, len(rings)) for w in (people * share, people * whole, people)])


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("state")
    args.add_argument("--count", type=int, default=300)
    args = args.parse_args()
    drawn = draw_all(np.random.default_rng(2020), args.state, args.count)
    rings = [shapely.LinearRing(ring) for _, _, ring in drawn]

    states = expand([args.state])
    with ProcessPoolExecutor(WORKERS, max_tasks_per_child=1) as pool:
        by_state = np.array(list(pool.map(count_state, states, repeat(rings))))
    out = [
        {
            "place": place,
            "km": round(km, 2),
            "ring": ring.ravel().tolist(),
            "population": population,
            "whole": whole,
            "touched": touched,
            "states": int(n),
        }
        for (place, km, ring), (population, whole, touched), n in zip(
            drawn, by_state.sum(axis=0).T, np.count_nonzero(by_state[:, 2], axis=0)
        )
    ]
    (DATA / "out").mkdir(parents=True, exist_ok=True)
    (DATA / "out" / f"{args.state}_truth.json").write_text(json.dumps(out))
    print(
        f"{len(out)} lassos, {sum(o['population'] < 1 for o in out)} with nobody inside, "
        f"{sum(o['states'] > 1 for o in out)} with people in several states"
    )


if __name__ == "__main__":
    main()
