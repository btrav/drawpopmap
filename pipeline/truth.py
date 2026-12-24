"""Make random lassos over a state and count each one the slow, exact way.

Usage: python pipeline/truth.py 08 --count 300

Uses the original block shapes, without snapping, tiles or stored totals, and shares only
the reading and water removal steps with the real pipeline.
Writes data/out/<state>_truth.json.
"""

import argparse
import json

import numpy as np
import shapely

from prepare import DATA, GRID_BITS, load_blocks, remove_water, to_grid

GROUND_M = 40_075_017 / 2**GRID_BITS  # Metres per grid unit at the equator.


def lasso(rng, center, radius, corners):
    """A wobbly closed loop, like one drawn by hand. Never crosses itself."""
    angle = np.sort(rng.uniform(0, 2 * np.pi, corners))
    wobble = sum(
        rng.uniform(0, 0.25) * np.sin(k * angle + rng.uniform(0, 2 * np.pi)) for k in (2, 3, 5)
    )
    r = radius * np.clip(1 + wobble, 0.2, None)
    return np.column_stack([center[0] + r * np.cos(angle), center[1] + r * np.sin(angle)])


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("state")
    args.add_argument("--count", type=int, default=300)
    args = args.parse_args()

    geoid, pop, water, geoms = load_blocks(args.state)
    lived = pop > 0
    geoid, pop, water, geoms = geoid[lived], pop[lived], water[lived], geoms[lived]
    geoms, _ = remove_water(args.state, geoid, water > 0, geoms)
    geoms = shapely.make_valid(to_grid(geoms))
    area = shapely.area(geoms)
    center = shapely.get_coordinates(shapely.centroid(geoms))
    tree = shapely.STRtree(geoms)

    rng = np.random.default_rng(2020)
    lo, hi = center.min(axis=0), center.max(axis=0)
    out = []
    for i in range(args.count):
        km = float(np.exp(rng.uniform(np.log(0.2), np.log(250))))
        # Half start where people live, half anywhere, to cover cities and empty country.
        c = center[rng.choice(len(pop), p=pop / pop.sum())] if i % 2 else rng.uniform(lo, hi)
        squash = np.cosh(np.pi * (1 - 2 * c[1] / 2**GRID_BITS))
        ring = lasso(rng, c, km * 1000 / GROUND_M * squash, int(rng.integers(40, 400)))
        shape = shapely.Polygon(ring)
        assert shape.is_valid
        shapely.prepare(shape)
        near = tree.query(shape, predicate="intersects")
        whole = shapely.contains_properly(shape, geoms[near])
        cut = near[~whole]
        share = shapely.area(shapely.intersection(geoms[cut], shape)) / area[cut]
        out.append(
            {
                "km": round(km, 2),
                "ring": ring.ravel().tolist(),
                "population": float(pop[near[whole]].sum() + (pop[cut] * share).sum()),
                "whole": int(pop[near[whole]].sum()),
                "touched": int(pop[near].sum()),
            }
        )
    (DATA / "out").mkdir(parents=True, exist_ok=True)
    (DATA / "out" / f"{args.state}_truth.json").write_text(json.dumps(out))
    print(f"{len(out)} lassos, {sum(o['population'] < 1 for o in out)} with nobody inside")


if __name__ == "__main__":
    main()
