"""Download the Census files for one or more states, or carry on after a failure.

Usage: python pipeline/download.py 08 42     (or "us" for the 50 states, DC and Puerto Rico)
       python pipeline/download.py --official   (rebuilds official_2020.csv)
       python pipeline/download.py --estimates  (July 2025, for estimate.py)

Every zip is tested, then its address, size and SHA-256 are recorded in sources.csv. Once
a file is recorded, a download that differs from the record is an error: the Census
Bureau has changed the file, and the totals need another look.
"""

import argparse
import csv
import hashlib
import re
import subprocess
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from common import DATA, OFFICIAL, STATES, expand

TIGER = "https://www2.census.gov/geo/tiger/TIGER2020"
# The server answers "Request Rejected" for these two counties' files. The same shapes are
# also published in the redistricting edition of TIGER 2020, so take them from there.
REJECTED = {"tl_2020_21147_areawater.zip", "tl_2020_48287_areawater.zip"}
OTHER_EDITION = "https://www2.census.gov/geo/tiger/TIGER2020PL/LAYER"
PL94 = (
    "https://www2.census.gov/programs-surveys/decennial/2020/data/"
    "01-Redistricting_File--PL_94-171"
)
ESTIMATES = "https://www2.census.gov/programs-surveys/popest/datasets/2020-2025"
SOURCES = Path(__file__).resolve().parent / "sources.csv"
CURL = ["curl", "-fsS", "--retry", "5", "--speed-limit", "1000", "--speed-time", "60"]
CONNECTIONS = 4  # Be polite to the Census server.


def read_sources():
    if not SOURCES.exists():
        return {}
    with open(SOURCES, newline="") as f:
        return {row["url"]: (int(row["bytes"]), row["sha256"]) for row in csv.DictReader(f)}


def write_sources(sources):
    with open(SOURCES, "w", newline="") as f:
        out = csv.writer(f, lineterminator="\n")
        out.writerow(["url", "bytes", "sha256"])
        out.writerows([url, *sources[url]] for url in sorted(sources))


def read_page(url):
    return subprocess.run([*CURL, url], capture_output=True, text=True, check=True).stdout


def fetch(url, path, recorded):
    """Download one zip unless a good copy is here, and return its size and SHA-256."""
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(path.name + ".part")
    if not path.exists():
        # "-C -" carries on from a partial file.
        got = subprocess.run([*CURL, "-C", "-", "-o", part, url], capture_output=True, text=True)
        if got.returncode and not (part.exists() and zipfile.is_zipfile(part)):
            raise RuntimeError(got.stderr.strip())
    file = path if path.exists() else part
    with open(file, "rb") as f:
        found = file.stat().st_size, hashlib.file_digest(f, "sha256").hexdigest()
    try:
        if recorded:
            if found != recorded:
                raise RuntimeError(f"differs from {SOURCES.name}")
        elif path.suffix == ".zip" and (bad := zipfile.ZipFile(file).testzip()):
            raise RuntimeError(f"{bad} inside is damaged")
    except (RuntimeError, zipfile.BadZipFile):
        file.unlink()  # So that the next run starts it again.
        raise
    file.rename(path)
    return found


def fetch_all(jobs):
    """jobs: {url: path}. Finishes what it can, then reports anything that failed."""
    sources, failed = read_sources(), []
    with ThreadPoolExecutor(CONNECTIONS) as pool:
        running = {pool.submit(fetch, url, p, sources.get(url)): url for url, p in jobs.items()}
        for done, job in enumerate(as_completed(running), 1):
            url = running[job]
            try:
                sources[url] = job.result()
            except Exception as error:
                failed.append(url)
                print(f"FAILED {url}: {error}", flush=True)
            if done % 500 == 0 or done == len(jobs):
                write_sources(sources)
                size = sum(sources[u][0] for u in jobs if u in sources) / 1e9
                print(f"{done:,} of {len(jobs):,} files, {size:.2f} GB", flush=True)
    if failed:
        raise SystemExit(f"{len(failed)} files failed. Run the same command to try them again.")


def block_and_water_files(states):
    listing = read_page(f"{TIGER}/AREAWATER/")
    jobs = {}
    for state in states:
        name = f"tl_2020_{state}_tabblock20.zip"
        jobs[f"{TIGER}/TABBLOCK20/{name}"] = DATA / "raw" / f"blocks_{state}" / name
        for name in sorted(set(re.findall(rf"tl_2020_{state}\d{{3}}_areawater\.zip", listing))):
            edition = OTHER_EDITION if name in REJECTED else TIGER
            jobs[f"{edition}/AREAWATER/{name}"] = DATA / "raw" / f"water_{state}" / name
    return jobs


def build_official():
    """Take state and county counts from the redistricting files, which are made separately.

    In their geography table, column 3 is the kind of area, 10 the code and 91 the population.
    """
    folder = DATA / "raw" / "official"
    jobs = {f"{PL94}/National/us2020.npl.zip": folder / "us2020.npl.zip"}
    known = {url.rpartition("/")[0] + "/": url for url in read_sources() if url.startswith(PL94)}
    for name in STATES.values():
        at = f"{PL94}/{name}/"
        url = known.get(at) or at + re.search(r'href="(\w\w2020\.pl\.zip)"', read_page(at))[1]
        jobs[url] = folder / url.rpartition("/")[2]
    fetch_all(jobs)

    rows = {}
    for path in sorted(folder.glob("*.zip")):
        with zipfile.ZipFile(path) as z:
            geo = next(n for n in z.namelist() if "geo2020" in n)
            for line in z.read(geo).decode("latin-1").splitlines():
                f = line.split("|")
                if f[2] not in ("010", "040", "050") or f[3] != "00":
                    continue
                code = "us" if f[2] == "010" else f[8].split("US")[1]
                if code != "us" and code[:2] not in STATES:
                    continue
                # State rows are in both the national and the state file, and must agree.
                assert rows.setdefault(code, (f[86], int(f[90])))[1] == int(f[90]), code
    # The national count leaves out Puerto Rico.
    for parent, length in [("us", 2), *((s, 5) for s in STATES)]:
        parts = [p for c, (_, p) in rows.items() if len(c) == length and c != "us"
                 and (c != "72" if parent == "us" else c[:2] == parent)]  # fmt: skip
        assert sum(parts) == rows[parent][1], f"{parent} does not add up"
    with open(OFFICIAL, "w", newline="") as f:
        out = csv.writer(f, lineterminator="\n")
        out.writerow(["code", "name", "population"])
        out.writerows([c, *rows[c]] for c in sorted(rows, key=lambda c: (c != "us", len(c), c)))
    print(f"{OFFICIAL.name}: {len(rows):,} rows, national {rows['us'][1]:,}")


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("states", nargs="*")
    args.add_argument("--official", action="store_true")
    args.add_argument("--estimates", action="store_true")
    args = args.parse_args()
    if args.official:
        build_official()
    if args.estimates:
        files = "cities/totals/sub-est2025.csv", "puerto-rico/asrh/cc-est2025-agesex-72.csv"
        folder = DATA / "raw" / "estimates"
        fetch_all({f"{ESTIMATES}/{name}": folder / name.rpartition("/")[2] for name in files})
    if args.states:
        fetch_all(block_and_water_files(expand(args.states)))


if __name__ == "__main__":
    main()
