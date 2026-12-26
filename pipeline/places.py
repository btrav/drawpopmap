"""Write src/places.ts: well-known places and their 2020 populations, for fun comparisons.

Usage: python pipeline/places.py

Needs the files from "download.py --official" and from world.py. US counts are official. Country
populations are the sums of the same world grid that the site uses, so like is compared with like.
"""

import re
import zipfile
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import rasterio
import shapely

import world
from common import DATA, ROOT, STATES
from world import GRID, WORK, WORKERS, download, draw_countries, find_people, read_people

BIG_CITY = 300_000
# How far out to sea to look for the coast, in km.
REACH = 10
CAPITALS = """Montgomery AL, Juneau AK, Phoenix AZ, Little Rock AR, Sacramento CA, Denver CO, Hartford CT,
Dover DE, Tallahassee FL, Atlanta GA, Boise City ID, Springfield IL, Indianapolis IN, Des Moines IA,
Topeka KS, Frankfort KY, Baton Rouge LA, Augusta ME, Annapolis MD, Boston MA, Lansing MI, St. Paul MN,
Jackson MS, Jefferson City MO, Helena MT, Lincoln NE, Carson City NV, Concord NH, Trenton NJ,
Santa Fe NM, Albany NY, Raleigh NC, Bismarck ND, Columbus OH, Oklahoma City OK, Salem OR,
Harrisburg PA, Providence RI, Columbia SC, Pierre SD, Nashville TN, Austin TX, Salt Lake City UT,
Montpelier VT, Richmond VA, Olympia WA, Charleston WV, Madison WI, Cheyenne WY"""
FAMOUS = """Aspen CO, Key West FL, Sedona AZ, Roswell NM, Santa Monica CA, Beverly Hills CA,
Palm Springs CA, Atlantic City NJ, Napa CA, Santa Cruz CA, Berkeley CA, Boulder CO, Ann Arbor MI,
Salem MA, Gettysburg PA, Niagara Falls NY, Savannah GA, Charleston SC, Fargo ND, Flagstaff AZ,
Green Bay WI, Burlington VT, Pasadena CA, Fort Lauderdale FL, Orlando FL, Cambridge MA, Dodge City KS,
Anchorage AK, Reno NV, Chattanooga TN, Buffalo NY, Spokane WA, Galveston TX, Moab UT, Williamsburg VA,
Traverse City MI, Astoria OR, Park City UT, Carmel-by-the-Sea CA, Tombstone AZ, Deadwood SD,
Calabasas CA, Telluride CO, Vail CO, Newport RI"""
# Countries whose borders are in serious dispute are left out, because any number would take a side.
# So are the tiniest, which a map of 1 km squares can't count well.
COUNTRIES = """Afghanistan, Albania, Algeria, Angola, Australia, Austria, Bahrain, Bangladesh, Barbados,
Belgium, Belize, Benin, Bhutan, Bolivia, Botswana, Brazil, Bulgaria, Burkina Faso, Burundi, Cambodia,
Cameroon, Canada, Chad, Chile, Colombia, Costa Rica, Croatia, Cuba, Czechia, Denmark, Ecuador,
Egypt, El Salvador, Estonia, Ethiopia, Fiji, Finland, France, Gabon, Germany, Ghana, Greece, Guatemala,
Haiti, Honduras, Hungary, Iceland, Indonesia, Iran, Iraq, Ireland, Italy, Jamaica, Japan, Jordan,
Kazakhstan, Kenya, Kuwait, Laos, Latvia, Lebanon, Liberia, Libya, Lithuania, Luxembourg, Madagascar,
Malawi, Malaysia, Mali, Malta, Mauritius, Mexico, Mongolia, Montenegro, Mozambique, Myanmar,
Namibia, Nepal, Netherlands, New Zealand, Nicaragua, Niger, Nigeria, Norway, Oman, Panama,
Paraguay, Peru, Philippines, Poland, Portugal, Qatar, Romania, Rwanda, Samoa, Saudi Arabia, Senegal,
Singapore, Slovakia, Slovenia, South Africa, South Korea, Spain, Sri Lanka, Suriname, Sweden,
Switzerland, Tanzania, Thailand, Tonga, Tunisia, Turkey, Uganda, United Arab Emirates, United Kingdom,
Uruguay, Vietnam, Zambia, Zimbabwe"""
THE = {"Netherlands", "Philippines", "United Arab Emirates", "United Kingdom"}


def listed(text):
    return [name.strip() for name in text.replace("\n", " ").split(",")]


def read_us():
    """[name, people, longitude, latitude] for the cities and states."""
    cities, states = {}, []
    # Where people live, block by block. The middle of a city's legal area can be out at sea,
    # as San Francisco's is, and then a shape around the city wouldn't seem to hold it.
    middles = defaultdict(lambda: np.zeros(3))
    for path in sorted((DATA / "raw" / "official").glob("*2020.pl.zip")):
        with zipfile.ZipFile(path) as z:
            geo = next(n for n in z.namelist() if "geo2020" in n)
            for line in z.read(geo).decode("latin-1").splitlines():
                f = line.split("|")
                if f[2] == "750" and f[90] != "0":
                    people = int(f[90])
                    part = people * np.array([1, float(f[93]), float(f[92])])
                    middles[f[12]] += part
                    middles[f[12] + f[29]] += part
                if f[3] != "00" or f[2] not in ("040", "160") or f[8].split("US")[1][:2] not in STATES:
                    continue
                name, people, code = f[86], int(f[90]), f[8].split("US")[1]
                if f[2] == "040":
                    states.append([name, people, code])
                    state = name
                else:
                    cities[name, f[1]] = (state, people, code)
    wanted = {*listed(CAPITALS), *listed(FAMOUS)}
    found = {}
    for (name, code), (state, people, place) in cities.items():
        # Official names such as "Louisville/Jefferson County metro government (balance)".
        short = re.split(r"/| city|-Davidson|-Fayette| \(", name.removeprefix("Urban "))[0]
        listed_as = f"{short} {code}"
        if people >= BIG_CITY or listed_as in wanted:
            assert (short, state) not in found, short
            found[short, state] = (people, place)
            wanted.discard(listed_as)
    assert not wanted, f"not found: {wanted}"
    out = []
    for (name, state), place in found.items():
        full = {"New York": "New York City", "Washington": "Washington, DC",
                "Boise City": "Boise, Idaho"}.get(name, f"{name}, {state}")
        out.append([full, *place])
    for name, *place in states:
        if name != "District of Columbia":
            out.append([f"{name} State" if name in ("New York", "Washington") else name, *place])
    for place in out:
        people, lng, lat = middles[place.pop()]
        assert people == place[1], f"{place[0]}'s blocks don't add up"
        place += [lng / people, lat / people]
    return out


def add_up(blocks):
    """People in each 1 km square of some blocks of the grid."""
    found = []
    with rasterio.open(GRID) as grid:
        for r, c in blocks:
            row, column, people = read_people(grid, r, c)
            keys, at = np.unique(row // 10 * 100_000 + column // 10, return_inverse=True)
            found.append(np.column_stack([keys, np.bincount(at, people)]))
    return np.concatenate(found)


def read_countries():
    outlines = download()
    names = draw_countries(outlines)
    busy, _ = find_people()
    blocks = [(r, c) for r, columns in enumerate(busy) for c in columns]
    with ProcessPoolExecutor(WORKERS) as pool:
        squares = np.concatenate(list(pool.map(add_up, [blocks[i::32] for i in range(32)])))
    row, column = np.divmod(squares[:, 0].astype(np.int64), 100_000)
    picture = np.pad(np.load(WORK / "countries.npy"), REACH)
    row, column = row + REACH, column + REACH
    place = picture[row, column].astype(int)
    # Squares whose middle is in the water belong to the nearest coast.
    steps = range(-REACH, REACH + 1)
    for down, right in sorted(((d, r) for d in steps for r in steps), key=lambda s: s[0] ** 2 + s[1] ** 2):
        wet = np.flatnonzero(place == 0)
        place[wet] = picture[row[wet] + down, column[wet] + right]
    lost = squares[place == 0, 1].sum() / squares[:, 1].sum()
    assert lost < 0.0005, f"{lost:.3%} of people are far from any country"
    _, shapes = world.read_countries(outlines)
    people = np.bincount(place, squares[:, 1], len(names))
    out = []
    for name in listed(COUNTRIES):
        i = names.index(name)
        point = shapely.point_on_surface(max(shapely.get_parts(shapes[i - 1]), key=shapely.area))
        out.append([f"the {name}" if name in THE else name, float(people[i]), point.x, point.y])
    return out


def main():
    us, countries = read_us(), read_countries()
    line = lambda p: f"{p[0]}|{round(p[1])}|{p[2]:.2f}|{p[3]:.2f}"
    block = lambda name, places: (
        f"export const {name} = `\n" + "\n".join(map(line, sorted(places, key=lambda p: p[1]))) + "\n`;\n"
    )
    (ROOT / "src" / "places.ts").write_text(
        "// Made by pipeline/places.py. Each line is a name, its people in 2020, longitude and latitude.\n\n"
        "/** US cities and states: official 2020 Census counts. */\n"
        + block("US_PLACES", us)
        + "\n/** Countries: sums of the world grid. */\n"
        + block("COUNTRIES", [[n, float(f"{p:.3g}"), x, y] for n, p, x, y in countries])
    )
    print(len(us), "US places,", len(countries), "countries")


if __name__ == "__main__":
    main()
