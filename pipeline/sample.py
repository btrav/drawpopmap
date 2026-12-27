"""Make the small set of files that the automatic tests count from: Washington, DC.

Usage: python pipeline/sample.py     (after download.py 11, prepare.py 11 and estimate.py)

Writes src/count/sample/: the data as the site gets it, and 40 shapes with their exact counts.
"""

import gzip
import json
import shutil
import subprocess
import sys

from common import DATA, ROOT, SITE_DATA

SAMPLE = ROOT / "src" / "count" / "sample"


def main():
    for script in (["package.py", "11"], ["truth.py", "11", "--count", "150"]):
        subprocess.run([sys.executable, ROOT / "pipeline" / script[0], *script[1:]], check=True)
    shutil.rmtree(SAMPLE, ignore_errors=True)
    shutil.copytree(SITE_DATA / "11", SAMPLE, ignore=shutil.ignore_patterns("_headers", "overview*"))
    shapes = [
        {"km": s["km"], "population": s["population"], "ring": [round(v, 1) for v in s["ring"]]}
        for s in json.loads((DATA / "out" / "11_truth.json").read_text())
        if s["km"] < 12 and s["population"] > 0  # Bigger ones go around the whole city.
    ][:40]
    data = json.dumps(shapes, separators=(",", ":")).encode()
    (SAMPLE / "shapes.json.gz").write_bytes(gzip.compress(data, 9, mtime=0))
    print(f"{len(shapes)} shapes, {sum(p.stat().st_size for p in SAMPLE.rglob('*.*')) / 1e3:.0f} kB")


if __name__ == "__main__":
    main()
