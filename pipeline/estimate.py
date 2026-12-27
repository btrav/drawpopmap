"""Work out how much each 2020 Census block grew by July 2025.

Usage: python pipeline/estimate.py     (after download.py --official --estimates)

The Census Bureau estimates July 2025 for cities, towns and counties, not blocks. So every block
gets the growth of its city or town, or of the rest of its county if it is in neither. Then each
county is scaled so that its blocks add up to the county's estimate.

Writes data/prepared/growth.npy: the block codes in order, and the growth of each.
"""

import csv
import zipfile
from collections import defaultdict

import numpy as np

from common import DATA, GROWTH, STATES

RAW = DATA / "raw" / "estimates"
OFFICIAL_FILES = DATA / "raw" / "official"
PUERTO_RICO = "cc-est2025-agesex-72.csv"  # It has no estimates for places, only for municipios.
REST = "99990"  # The code for the rest of a county or town, outside its cities.
BLOCK = np.dtype([("block", "<i8"), ("growth", "<f8")])


def read_blocks(path):
    """The code, county, town, city and people of every block with people in a state."""
    with zipfile.ZipFile(path) as z:
        name = next(n for n in z.namelist() if "geo2020" in n)
        for line in z.read(name).decode("latin-1").splitlines():
            f = line.split("|")
            if f[2] == "750" and f[90] != "0":
                yield f[9], f[14], f[17], f[29], int(f[90])


def read_estimates():
    """{(state, county, town, city): (April 2020, July 2025)}, with "" where a level isn't given."""
    rows = {}
    with open(RAW / "sub-est2025.csv", newline="", encoding="latin-1") as f:
        for row in csv.DictReader(f):
            town = row["COUSUB"] if row["SUMLEV"] in ("061", "071") else ""
            city = row["PLACE"] if row["SUMLEV"] in ("157", "071") else ""
            if row["SUMLEV"] in ("050", "157", "061", "071"):
                people = int(row["ESTIMATESBASE2020"]), int(row["POPESTIMATE2025"])
                rows[row["STATE"], row["COUNTY"], town, city] = people
    with open(RAW / PUERTO_RICO, newline="", encoding="latin-1") as f:
        years = defaultdict(dict)
        for row in csv.DictReader(f):
            years[row["MUNICIPIO"]][row["YEAR"]] = int(row["POPESTIMATE"])
        for county, people in years.items():
            rows["72", county, "", ""] = people["1"], people[max(people, key=int)]
    return rows


def check_cities(cities):
    """Cities whose borders haven't changed must be close to their own estimate."""
    off = []
    with open(RAW / "sub-est2025.csv", newline="", encoding="latin-1") as f:
        for row in csv.DictReader(f):
            census, ours = cities.get((row["STATE"], row["PLACE"]), (0, 0))
            base, now = int(row["ESTIMATESBASE2020"]), int(row["POPESTIMATE2025"])
            if row["SUMLEV"] == "162" and census >= 1000 and abs(base - census) <= 0.002 * census:
                off.append(abs(ours - now) / now)
    close = np.mean(np.array(off) <= 0.005)
    print(f"{len(off):,} cities of 1,000 or more kept their borders; {close:.1%} are within 0.5%, the worst {max(off):.1%} off")
    assert close > 0.98


def main():
    estimates = read_estimates()
    # Connecticut's estimates are for its new regions, not its old counties. Towns are the same.
    region = {town: county for state, county, town, city in estimates if state == "09" and town and not city}

    out, summary = [], []
    cities = defaultdict(lambda: [0, 0.0])
    for state, folder in STATES.items():
        path = next(p for p in OFFICIAL_FILES.glob("*2020.pl.zip") if p.name[:2] == POSTAL[state])
        blocks = list(read_blocks(path))
        codes = np.array([int(b[0]) for b in blocks])
        people = np.array([b[4] for b in blocks], float)
        counties, growth, used = [], np.zeros(len(blocks)), defaultdict(int)
        for i, (_, county, town, city, n) in enumerate(blocks):
            county = region[town] if state == "09" else county
            counties.append(county)
            tries = [(town, city), (town, REST), (town, ""), ("", city), ("", REST), ("", "")]
            for level, (t, c) in enumerate(tries):
                base, now = estimates.get((state, county, t, c), (0, 0))
                if base:
                    growth[i] = now / base
                    used[level] += n
                    break
            else:
                raise SystemExit(f"no estimate for county {state}{county}")
        # Make every county add up to its estimate.
        names, county = np.unique(counties, return_inverse=True)
        want = np.array([estimates[state, c, "", ""][1] for c in names], float)
        got = np.bincount(county, people * growth)
        scale = want / got
        growth *= scale[county]
        for i, (_, _, _, city, n) in enumerate(blocks):
            if city != "99999":
                sums = cities[state, city]
                sums[0] += n
                sums[1] += n * growth[i]
        saved = np.zeros(len(blocks), BLOCK)
        saved["block"], saved["growth"] = codes, growth
        out.append(saved)
        summary.append((state, len(names), scale.min(), scale.max(), dict(used), (people * growth).sum()))
        print(f"{state} {len(names)} counties, scaled {scale.min():.4f} to {scale.max():.4f}, "
              f"{(people * growth).sum():,.0f} people; {dict(used)}", flush=True)
    out = np.concatenate(out)
    out.sort(order="block")
    np.save(GROWTH, out)
    print(f"{sum(s[5] for s in summary):,.0f} people in July 2025, growth {out['growth'].min():.3f} to {out['growth'].max():.3f}")
    check_cities(cities)


POSTAL = dict(zip(STATES, (
    "al ak az ar ca co ct de dc fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny "
    "nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy pr"
).split()))  # fmt: skip

if __name__ == "__main__":
    main()
