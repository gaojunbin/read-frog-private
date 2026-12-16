"""Rebuild the offline rank lists from wordfreq 3.1.1. Requires msgpack 1.1.0."""
import gzip
import hashlib
import itertools
from pathlib import Path
import sys
import zipfile

import msgpack

# https://pypi.org/project/wordfreq/3.1.1/#files
wheel = Path(sys.argv[1])
if hashlib.sha256(wheel.read_bytes()).hexdigest() != "4b1c6ecffc6198be3396d5cf871c4423ca71c907c231348d352dd54d62b97473":
    raise ValueError("Expected wordfreq-3.1.1-py3-none-any.whl")

target = Path(__file__).resolve().parents[1] / "src" / "ranks"
target.mkdir(exist_ok=True)
with zipfile.ZipFile(wheel) as archive:
    for code in "en zh ja es fr it pt ca de nl sv nb fi ru uk pl cs mk".split():
        bins = msgpack.unpackb(gzip.decompress(archive.read(f"wordfreq/data/small_{code}.msgpack.gz")), raw=False)
        words = itertools.islice(itertools.chain.from_iterable(bins[1:]), 20000)
        (target / f"{code}.gz").write_bytes(gzip.compress("\n".join(words).encode(), mtime=0))
    metadata = archive.read("wordfreq-3.1.1.dist-info/METADATA").decode()
    credits = metadata[metadata.index("## License"):]
    (target / "NOTICE.md").write_text(
        "# Offline rank lists\n\n"
        "These data files adapt the first 20,000 ranks of each small frequency list from "
        "[wordfreq 3.1.1](https://pypi.org/project/wordfreq/3.1.1/) by Robyn Speer. "
        "The adaptation flattens frequency bins in rank order and compresses one word per line. "
        "The data remain under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). "
        "The original credits follow.\n\n" + credits.rstrip() + "\n", encoding="utf-8"
    )
