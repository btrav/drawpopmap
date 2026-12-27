"""Which part of a region each person is in, by more exact borders than the ones that are drawn.

Natural Earth's borders are fine to look at, but they can be a kilometer or two off. Around a city
that puts many people in the wrong region: Conakry would have 36,000 people and not 1.9 million.
geoBoundaries (https://www.geoboundaries.org, CC BY 4.0) has a detailed file for almost every
country. Each of its units goes to the region with the same name, or else the one it mostly covers.
"""

import re
import urllib.request
from collections import Counter

import numpy as np
import pyogrio
import shapely

from common import DATA
from regions import code_of

pyogrio.set_gdal_config_options({"OGR_GEOJSON_MAX_OBJ_SIZE": 0})  # Any size.
SOURCE = "https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/main/releaseData/gbOpen/{0}/{1}/geoBoundaries-{0}-{1}{2}.geojson"
RAW = DATA / "borders" / "units"
CODES = {"PSX": "PSE", "KOS": "XKX", "SDS": "SSD"}  # Where Natural Earth has its own.
# Countries whose first level is larger than our regions, divided in another way, or less exact than the second.
LEVELS = {code: "ADM2" for code in "ARG AZE BRA CIV ERI GRC IRL ITA KHM MAR MWI NOR NPL OMN PAN QAT SVN VNM".split()} | {"BIH": "ADM3"}
NONE = {"NCL", "PYF"}  # These have no file.
# These put more of the cities that GeoNames lists in the wrong region than Natural Earth
# does, or give regions numbers that are much further from official ones, or put regions together.
WRONG = {"AFG", "ARM", "BTN", "CAF", "CHN", "EGY", "HUN", "IRQ", "MDG", "NER"}
HUGE = {"CAN"}  # Take the simplified file.
ALIASES = {
    "KAZ": {"Almaty": "Almaty City"},
}
EXACT = 0.0002  # Degrees, about 20 meters. The people are in squares of 100 meters.
KIND = re.compile(r"\b(province|region|governorate|governate|municipality|county|district|state|oblast|prefecture|city|department|autonomous|el)\b", re.I)


def read_units(country):
    """The names and shapes of a country's units, or nothing."""
    if country in NONE | WRONG:
        return [], np.array([])
    RAW.mkdir(parents=True, exist_ok=True)
    code, level = CODES.get(country, country), LEVELS.get(country, "ADM1")
    path = RAW / f"{code}-{level}.gpkg"
    if not path.exists():
        raw = RAW / f"{code}-{level}.geojson"
        urllib.request.urlretrieve(SOURCE.format(code, level, "_simplified" if country in HUGE else ""), raw)
        frame = pyogrio.read_dataframe(raw, columns=["shapeName"])
        frame["geometry"] = shapely.make_valid(shapely.simplify(shapely.force_2d(frame.geometry.values), EXACT))
        pyogrio.write_dataframe(frame, path, promote_to_multi=True)
        raw.unlink()  # These are 2 GB together.
    frame = pyogrio.read_dataframe(path)
    return frame.shapeName.astype(str).tolist(), frame.geometry.values


def match(country, names, shapes):
    """Give each unit to a region. Returns shapes, and the number of the region that each belongs to.

    A region that no unit belongs to keeps its own shape. It comes last, so that it goes over the others.
    """
    unit_names, units = read_units(country)
    rough = lambda many: shapely.make_valid(shapely.simplify(many, 0.002))
    regions = rough(np.asarray(shapes))
    owner = np.full(len(units), -1)
    if len(units):
        shared = np.zeros((len(units), len(regions)))
        thin = rough(units)
        unit, region = shapely.STRtree(regions).query(thin, predicate="intersects")
        shared[unit, region] = shapely.area(shapely.intersection(thin[unit], regions[region]))
        owner = np.where(shared.max(1) > 0, shared.argmax(1), -1)
        plain = lambda name: code_of(KIND.sub("", name))
        times = Counter(plain(name) for name in names if name)
        known = {plain(name): i for i, name in enumerate(names) if name and times[plain(name)] == 1}
        known |= {code_of(name): i for i, name in enumerate(names) if name}
        for i, name in enumerate(unit_names):
            name = ALIASES.get(country, {}).get(name, name)
            same = known.get(code_of(name), known.get(plain(name)))
            if same is not None and shapely.distance(thin[i], regions[same]) < (0 if country in LEVELS else 0.1) + 1e-9:
                owner[i] = same
    kept = [i for i, o in enumerate(owner) if o >= 0]
    alone = [i for i in range(len(regions)) if i not in set(owner[kept].tolist())]
    return [*(units[i] for i in kept), *(shapes[i] for i in alone)], [*owner[kept].tolist(), *alone]
