"""Paths, state codes and official counts shared by the pipeline scripts."""

import csv
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
SITE_DATA = ROOT / "public" / "data"  # Served with the site.
LEAF = 12  # Zoom of the tiles.
GRID_BITS = 24  # Corners snap to a 2^24 world grid: under 2.4 m on the ground.
TILE_SIZE = 2 ** (GRID_BITS - LEAF)  # Grid units along one side of a tile.
OFFICIAL = ROOT / "pipeline" / "official_2020.csv"
GROWTH = DATA / "prepared" / "growth.npy"  # How much each block grew by July 2025.

# Census codes for the 50 states, DC and Puerto Rico, with the folder names of the official counts.
STATES = {
    "01": "Alabama", "02": "Alaska", "04": "Arizona", "05": "Arkansas", "06": "California",
    "08": "Colorado", "09": "Connecticut", "10": "Delaware", "11": "District_of_Columbia",
    "12": "Florida", "13": "Georgia", "15": "Hawaii", "16": "Idaho", "17": "Illinois",
    "18": "Indiana", "19": "Iowa", "20": "Kansas", "21": "Kentucky", "22": "Louisiana",
    "23": "Maine", "24": "Maryland", "25": "Massachusetts", "26": "Michigan", "27": "Minnesota",
    "28": "Mississippi", "29": "Missouri", "30": "Montana", "31": "Nebraska", "32": "Nevada",
    "33": "New_Hampshire", "34": "New_Jersey", "35": "New_Mexico", "36": "New_York",
    "37": "North_Carolina", "38": "North_Dakota", "39": "Ohio", "40": "Oklahoma", "41": "Oregon",
    "42": "Pennsylvania", "44": "Rhode_Island", "45": "South_Carolina", "46": "South_Dakota",
    "47": "Tennessee", "48": "Texas", "49": "Utah", "50": "Vermont", "51": "Virginia",
    "53": "Washington", "54": "West_Virginia", "55": "Wisconsin", "56": "Wyoming",
    "72": "Puerto_Rico",
}  # fmt: skip


def expand(names):
    """Turn command line state codes into a list, where "us" means every state."""
    if names == ["us"]:
        return list(STATES)
    unknown = set(names) - set(STATES)
    if unknown:
        raise SystemExit(f"Unknown state codes: {', '.join(sorted(unknown))}")
    return names


def official_counts():
    """Official 2020 population by code: "us", two digits for a state, five for a county."""
    with open(OFFICIAL, newline="") as f:
        return {row["code"]: int(row["population"]) for row in csv.DictReader(f)}


def saved_folder(state):
    """Where prepare.py keeps a finished state."""
    return DATA / "prepared" / f"{state}_z{LEAF}"
