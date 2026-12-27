"""Write the borders and counts behind tapping a state or a country.

Usage: python pipeline/pick.py      (after borders.py, about a minute)

Writes to public/places/:
  index.bin  which countries are near each spot, see write_index
  <code>.bin  one country: its borders, the regions in it, and who lives in each
"""

import csv
import gzip
import json
import math
import shutil
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pyogrio
import shapely
from shapely.geometry import LineString

from borders import PEOPLE, RAW, SKIPPED, US
from common import DATA, GRID_BITS, ROOT, SITE_DATA, STATES, official_counts

OUT = ROOT / "public" / "places"
GRID = 2**GRID_BITS
STATE_LINES = "https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_us_state_500k.zip"
EARTH = 40_075.017  # Kilometers around the equator.
DETAIL = 450  # A border may be off by this part of the size of the smaller place next to it.
SMALLEST = 0.02  # But no more exact than this many kilometers.
CELL = 0.5  # Degrees across a cell of the index.
NEAR = 0.1  # And how far outside a cell a country still counts as near it.

# Natural Earth's own codes, for places without an ISO code or with someone else's.
JOINED = {"BRI": "BRA", "KAB": "KAZ", "WSB": "ESB"}
IGNORED = {*SKIPPED, "PRI"}  # Puerto Rico comes with the states.
TOO_SMALL = {"GIB", "MCO", "VAT"}  # Drawn so roughly that their numbers would be badly wrong.
NAMES = {
    "BHS": "Bahamas",
    "CHN": "China",
    "CYN": "Northern Cyprus",
    "SAH": "Western Sahara, east of the berm",
    "CNM": "UN Buffer Zone in Cyprus",
    "ESB": "Akrotiri and Dhekelia",
    "IOA": "Christmas and Cocos Islands",
    "USA": "United States",
}


def to_grid(points):
    lat = np.radians(np.clip(points[:, 1], -85, 85))
    return np.column_stack([(points[:, 0] / 360 + 0.5) * GRID, (0.5 - np.arcsinh(np.tan(lat)) / (2 * math.pi)) * GRID])


def km_per_unit(y):
    """How many kilometers a grid unit is, this far down the world."""
    return EARTH / GRID / math.cosh(math.pi * (1 - 2 * y / GRID))


def area_of(shape):
    """Square kilometers on the ground, on a sphere of the same area as the Earth."""
    rad = lambda points: np.column_stack([np.radians(points[:, 0]), np.sin(np.radians(points[:, 1]))]) * 6371.0072
    return shapely.area(shapely.transform(shapely.segmentize(shape, 0.1), rad))


def in_one_piece(shapes):
    """Move parts past the 180° line, so that a country on both sides of it isn't as wide as the world."""
    west, _, east, _ = shapely.total_bounds(shapes)
    if east - west < 300:
        return shapes
    moved = []
    for shape in shapes:
        parts = [
            shapely.transform(p, lambda c: c + [360, 0]) if p.bounds[2] <= 0 else p for p in shapely.get_parts(shape)
        ]
        moved.append(shapely.union_all(parts, grid_size=1e-7))
    return np.array(moved)


def cut_rings(places):
    """Cut the outlines where the places next to them change. Returns the lines, and each place's rings as lines.

    A ring is a list of line numbers, and ~n is line n backwards.
    """
    rings = []
    around = defaultdict(set)
    for p, shape in enumerate(places):
        for polygon in shapely.get_parts(shape):
            for r, ring in enumerate([polygon.exterior, *polygon.interiors]):
                points = [tuple(v) for v in np.rint(shapely.get_coordinates(ring)).astype(np.int64).tolist()]
                points = [a for a, b in zip(points, points[1:]) if a != b]
                if len(points) < 3:
                    continue
                rings.append((p, r == 0, points))
                for a, b, c in zip([points[-1], *points], points, [*points[1:], points[0]]):
                    around[b] |= {a, c}
                    around[b].add(("place", p))
    uses = defaultdict(set)
    for p, _, points in rings:
        for a, b in zip(points, [*points[1:], points[0]]):
            uses[frozenset((a, b))].add(p)
    lines, known, out = [], {}, [[] for _ in places]
    for p, is_outer, points in rings:
        n = len(points)
        side = [frozenset(uses[frozenset((points[i], points[(i + 1) % n]))]) for i in range(n)]
        # A corner is where the line starts to border someone else, or where three lines meet.
        corners = [i for i in range(n) if side[i] != side[i - 1] or sum(len(v) == 2 and v[0] != "place" for v in around[points[i]]) > 2]
        if not corners:
            corners = [min(range(n), key=lambda i: points[i])]  # So that a neighbor around it starts there too.
        ring = []
        for start, end in zip(corners, [*corners[1:], corners[0] + n]):
            line = tuple(points[i % n] for i in range(start, end + 1))
            back = line[::-1]
            if line in known:
                ring.append(known[line])
            elif back in known:
                ring.append(~known[back])
            else:
                known[line] = len(lines)
                ring.append(len(lines))
                lines.append((line, uses[frozenset(line[:2])]))
        out[p].append((is_outer, ring))
    return lines, out


def simplify(lines, off):
    """Drop points that nobody would miss. `off`: how many km each place's borders may be off."""
    done = []
    for points, places in lines:
        units = min(off[p] for p in places) / km_per_unit(np.mean([y for _, y in points]))
        line = LineString(points)
        done.append((np.rint(shapely.get_coordinates(line.simplify(units, preserve_topology=True))).astype(np.int64), units))
    return done


def view_of(boxes, busy):
    """The box to look at: the biggest part, and any others that reach into the box most people live in."""
    view = np.array(max(boxes)[1], float)
    west, east, south, north = busy or (-180, 180, -85, 85)
    (left, bottom), (right, top) = to_grid(np.array([[west, south], [east, north]], float))
    reaches = lambda box, turn: box[0] <= right + turn and box[2] >= left + turn and box[1] <= bottom and box[3] >= top
    # All of it may have been moved past the 180° line.
    turn = 0 if any(reaches(box, 0) for _, box in boxes) else GRID
    for _, (x0, y0, x1, y1) in boxes:
        if reaches((x0, y0, x1, y1), turn):
            view = np.array([*np.minimum(view[:2], (x0, y0)), *np.maximum(view[2:], (x1, y1))])
    lng = lambda x: round((x / GRID - 0.5) * 360, 2)
    lat = lambda y: round(math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / GRID)))), 2)
    return [lng(view[0]), lat(view[3]), lng(view[2]), lat(view[1])]


def join(rings, lines):
    points = []
    for n in rings:
        line = lines[n] if n >= 0 else lines[~n][::-1]
        points.extend(line[:-1].tolist())
    return points


def pack(version, shapes, facts, busy=None, whole=None):
    """Make a country's file.

    `facts` are what to say about each of `shapes`. `busy` is the box most people live in, and `whole`
    lists the shapes that make up the country, which goes last, if they are its regions.

    In the file, the points of all lines follow each other, as steps from the point before. `step` is how
    many grid units a 1 stands for, and `counts` has the number of points in each line. A place's shape is
    a list of polygons, each an outer ring and its holes, and rings list their lines as in cut_rings.
    """
    shapes = in_one_piece(np.asarray(shapes))
    size = np.array([math.sqrt(area_of(s)) for s in shapes])
    if whole:
        size = np.append(size, math.sqrt((size[whole] ** 2).sum()))
    off = np.maximum(size / DETAIL, SMALLEST)
    grid = shapely.set_precision(shapely.transform(shapes, to_grid), 1)
    if whole:
        grid = np.append(grid, shapely.union_all(grid[whole], grid_size=1))
    lines, rings = cut_rings(grid)
    done = simplify(lines, off)
    # Lines must still meet after rounding, so round them all alike: finely enough for the most exact one.
    finest = 2 ** max(0, math.floor(math.log2(min(units for _, units in done) / 2)))
    lines = [np.rint(points / finest).astype(np.int64) for points, _ in done]
    places = []
    for fact, mine, far, km in zip(facts, rings, off, size):
        polygons = []  # Each ring with its size and box, and whether it is a hole.
        for is_outer, ring in mine:
            points = np.array(join(ring, lines)).reshape(-1, 2) * finest
            if len(points) >= 3:
                x, y = points.T - points[0][:, None]
                area = abs(np.dot(x, np.roll(y, 1)) - np.dot(y, np.roll(x, 1))) / 2 * km_per_unit(points[:, 1].mean()) ** 2
                polygons.append((area, is_outer, ring, [*points.min(0).tolist(), *points.max(0).tolist()]))
        biggest = max(area for area, is_outer, *_ in polygons if is_outer)
        shape, boxes, keeping = [], [], False
        for area, is_outer, ring, box in polygons:
            keep = area == biggest or area >= (3 * far) ** 2  # Leave out specks.
            if is_outer:
                keeping = keep
                if keep:
                    shape.append([ring])
                    boxes.append((area, box))
            elif keep and keeping:
                shape[-1].append(ring)
        places.append({**fact, "km2": float(f"{km**2:.5g}"), "view": view_of(boxes, busy and fact["id"] in busy and busy[fact["id"]]), "shape": shape})
    used = sorted({n if n >= 0 else ~n for p in places for poly in p["shape"] for ring in poly for n in ring})
    number = {n: i for i, n in enumerate(used)}
    renumber = lambda n: number[n] if n >= 0 else ~number[~n]
    for p in places:
        p["shape"] = [[[renumber(n) for n in ring] for ring in poly] for poly in p["shape"]]
    flat, last = [], np.zeros(2, np.int64)
    counts = []
    for n in used:
        steps = np.diff(np.vstack([last, lines[n]]), axis=0)
        last = lines[n][-1]
        counts.append(len(steps))
        flat.append(steps)
    flat = np.concatenate(flat)
    return {"version": version, "step": finest, "counts": counts, "x": flat[:, 0].tolist(), "y": flat[:, 1].tolist(), "places": places}


def save(name, content):
    data = gzip.compress(json.dumps(content, ensure_ascii=False, separators=(",", ":")).encode(), 9, mtime=0)
    (OUT / f"{name}.bin").write_bytes(data)
    return len(data)


def read_busy():
    """The boxes that most people of each country and state live in, from the place search."""
    areas = json.loads(gzip.open(ROOT / "public" / "search.bin").read())["areas"]
    return {code: box for _, *box, code in areas}


def read_later():
    """July 2025 estimates for the states and Puerto Rico, by state code."""
    from estimate import PUERTO_RICO, RAW as FILES

    with open(FILES / "sub-est2025.csv", newline="", encoding="latin-1") as f:
        later = {row["STATE"]: int(row["POPESTIMATE2025"]) for row in csv.DictReader(f) if row["SUMLEV"] == "040"}
    with open(FILES / PUERTO_RICO, newline="", encoding="latin-1") as f:
        rows = list(csv.DictReader(f))
    last = max((row["YEAR"] for row in rows), key=int)
    later["72"] = sum(int(row["POPESTIMATE"]) for row in rows if row["YEAR"] == last)
    return later


def write_us(version, busy):
    if not (RAW / "cb500k.zip").exists():
        urllib.request.urlretrieve(STATE_LINES, RAW / "cb500k.zip")
    frame = pyogrio.read_dataframe(f"/vsizip/{RAW / 'cb500k.zip'}")
    frame = frame[frame.STATEFP.isin(STATES)].sort_values("STATEFP")
    official, later = official_counts(), read_later()
    facts = []
    for number, code, name in zip(frame.STATEFP, frame.STUSPS, frame.NAME):
        code = code if code == "PR" else f"US-{code}"
        name = "Washington, DC" if number == "11" else name
        facts.append({"id": code, "name": name, "people": official[number], "later": later[number]})
    whole = [i for i, fact in enumerate(facts) if fact["id"] != "PR"]
    total = lambda key: sum(facts[i][key] for i in whole)
    assert total("people") == 331_449_281
    facts.append({"id": "US", "name": NAMES["USA"], "people": total("people"), "later": total("later")})
    print(f"US: {save('US', pack(version, frame.geometry.values, facts, busy, whole)) / 1000:.0f} kB; July 2025: {total('later'):,}")
    return shapely.union_all(frame.geometry.values, grid_size=0.001)


def write_country(job):
    code, name, people, shape, version, busy = job
    fact = {"id": code, "name": name, "people": people}
    return save(code, pack(version, [shape], [fact], busy))


def write_index(shapes):
    """Which countries are in or near each half degree of the world, so that a tap loads only those.

    Going east along each row, from the north, `runs` has a number from `sets` and how many cells it is for.
    """
    codes, shapes = list(shapes), np.array(list(shapes.values()))
    pieces, owner = shapely.get_parts(shapes, return_index=True)
    west, north = (v.ravel() for v in np.meshgrid(np.arange(-180, 180, CELL), np.arange(90, -90, -CELL)))
    cells = shapely.box(west - NEAR, north - CELL - NEAR, west + CELL + NEAR, north + NEAR)
    cell, piece = shapely.STRtree(pieces).query(cells, predicate="intersects")
    near = [set() for _ in cells]
    for c, p in zip(cell.tolist(), owner[piece].tolist()):
        near[c].add(codes[p])
    near = [" ".join(sorted(n)) for n in near]
    sets = [name for name, _ in Counter(near).most_common()]
    number = {name: i for i, name in enumerate(sets)}
    runs = []
    for name in near:
        if runs and runs[-2] == number[name]:
            runs[-1] += 1
        else:
            runs += [number[name], 1]
    return save("index", {"cell": CELL, "sets": [name.split() for name in sets], "runs": runs})


def main():
    shutil.rmtree(OUT, ignore_errors=True)
    OUT.mkdir(parents=True)
    busy = read_busy()
    versions = {part: json.loads((SITE_DATA / part / "manifest.json").read_text())["version"] for part in ("us", "world")}
    people = Counter()
    with open(PEOPLE, newline="") as f:
        for row in csv.DictReader(f):
            people[JOINED.get(row["country"], row["country"])] += float(row["people"])
    frame = pyogrio.read_dataframe(RAW / "ne10c.json", columns=["ADM0_A3", "ISO_A2_EH", "NAME_EN"])
    own = {code: iso if len(iso) == 2 else code for code, iso in zip(frame.ADM0_A3, frame.ISO_A2_EH)}
    own["IOA"] = "IOA"  # Natural Earth gives it Australia's.
    names = dict(zip(frame.ADM0_A3, frame.NAME_EN)) | NAMES
    parts = defaultdict(list)
    for code, shape in zip(frame.ADM0_A3, frame.geometry):
        if code not in IGNORED | TOO_SMALL:
            parts[JOINED.get(code, code)].append(shapely.make_valid(shape))
    shapes = {own[code]: shapely.union_all(shape) for code, shape in parts.items()}
    assert len(shapes) == len(parts), "two countries have the same code"
    lost = set(people) - set(parts) - TOO_SMALL
    assert not lost, f"people in countries that were left out: {lost}"
    jobs = [
        (own[code], names[code], round(people[code]), shapes[own[code]], versions["world"], busy)
        for code in parts
        if code not in US
    ]
    with ProcessPoolExecutor(4) as pool:
        sizes = list(pool.map(write_country, jobs, chunksize=4))
    print(f"{len(jobs)} countries: {sum(sizes) / 1000:.0f} kB, the biggest {max(sizes) / 1000:.0f} kB; {sum(j[2] for j in jobs):,} people")
    shapes["US"] = write_us(versions["us"], busy)
    print(f"index: {write_index(shapes) / 1000:.0f} kB")


if __name__ == "__main__":
    main()
