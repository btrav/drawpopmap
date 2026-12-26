"""Write src/zones.ts: roughly where each time zone is, to choose where the map starts.

Usage: python pipeline/zones.py      (on a computer with /usr/share/zoneinfo, as Linux has)

The places come from the IANA time zone database, which is in the public domain. It only needs
running again if a new time zone is made.
"""

import re
from collections import defaultdict
from pathlib import Path

from common import ROOT

ZONES = Path("/usr/share/zoneinfo")
# Where roads are signed in miles: the UK and its islands, Liberia, and US territories.
MILES = {"GB", "IM", "JE", "GG", "LR", "GU", "AS", "MP", "VI"}

# These cities are far from the middle of a big country with one time zone, so start there instead.
MIDDLE = {"Asia/Kolkata": "22,79", "Asia/Shanghai": "33,110"}


def degrees(text):
    sign, digits = text[0], text[1:]
    whole = 2 if len(digits) in (4, 6) else 3
    return round(float(sign + "1") * (int(digits[:whole]) + int(digits[whole : whole + 2]) / 60))


def main():
    places = {}
    for line in (ZONES / "zone.tab").read_text().splitlines():
        if line.startswith("#"):
            continue
        country, position, name = line.split("\t")[:3]
        lat, lng = re.findall(r"[+-]\d+", position)
        kind = "u" if country == "US" else "m" if country in MILES else ""
        places[name] = f"{degrees(lat)},{degrees(lng)}{kind}"
    places.update(MIDDLE)
    # Browsers still use some old names, such as Asia/Calcutta.
    for line in (ZONES / "tzdata.zi").read_text().splitlines():
        if line.startswith("L "):
            _, new, old = line.split()
            if "/" in old and new in places:
                places.setdefault(old, places[new])
    areas = defaultdict(list)
    for name, place in sorted(places.items()):
        area, city = name.split("/", 1)
        areas[area].append(f"{city}:{place}")
    skip = {"US", "Canada", "Mexico", "Brazil", "Chile", "Etc"}  # Older still.
    lines = [f'  {area}: "{" ".join(cities)}",\n' for area, cities in areas.items() if area not in skip]
    (ROOT / "src" / "zones.ts").write_text(
        "/**\n"
        " * City:latitude,longitude for each time zone, by area. A u means a US state, and an m\n"
        " * another place that uses miles. Made by pipeline/zones.py.\n"
        " */\n"
        "export const ZONES: Record<string, string> = {\n" + "".join(lines) + "};\n"
    )


if __name__ == "__main__":
    main()
