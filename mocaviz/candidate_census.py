"""Serve only classes from the reviewed public all-members snapshot.

Eligibility is rechecked against the same public point packet as the unfiltered
viewer. The archive is immutable. A newly arrived object without an approved
classification never silently becomes a low-confidence match.
"""

import gzip
import hashlib
import json
import re
import struct
from urllib.request import urlopen

import numpy as np

# Populate only from the *published* and independently verified public release.
# Fields: record (numeric version ID), sha256 (viewer.npz), model_sha256, rows.
RELEASE = {
    "record": 25460277,
    "model_sha256": "03f72676aa995703ec3f3e598a27b793ad3c8ad1c33e09883c1084d786121082",
    "sha256": "50025eb53468170f68c1d0d0fe4278c3f7c9c2d30e4e15b98da596563c551b9c",
    "rows": 1353155
}
EXTRA_SAMPLES = ("previous-high", "previous-high-rv")
BASE = np.dtype(
    [("oid", "<u4"), ("host", "<u2"), ("flags", "u1"), ("reserved", "u1"), ("phase", "<f4", 6)]
)
STAR = np.dtype(
    [
        ("oid", "<u4"),
        ("host", "<u2"),
        ("flags", "u1"),
        ("class_id", "u1"),
        ("ray", "<f4", 3),
        ("tan", "<f4", 3),
        ("rv", "<f4"),
        ("adopted", "<f4"),
        ("opt", "<f4"),
        ("draw", "<f4"),
    ]
)


def download(path, release):
    if not re.fullmatch(r"[1-9][0-9]+", str(release["record"])):
        raise ValueError("Not a public version ID")
    url = "https://zenodo.org/records/" + str(release["record"]) + "/files/viewer.npz?download=1"
    h = hashlib.sha256()
    with urlopen(url, timeout=60) as source, path.open("wb") as out:
        while True:
            data = source.read(262144)
            if not data:
                break
            out.write(data)
            h.update(data)
            if out.tell() > 150 * 1024**2:
                raise ValueError("Oversize public census")
    if h.hexdigest() != release["sha256"]:
        raise ValueError("Census checksum mismatch")
    read(path, release)


def read(path, release):
    with np.load(path, allow_pickle=False) as f:
        if (
            int(f["model"]) != 32
            or int(f["version"]) != 2
            or str(f["model_sha256"]) != release["model_sha256"]
        ):
            raise ValueError("Wrong model or release")
        hosts, records, date = f["hosts"], f["stars"], str(f["date"])
    if (
        records.dtype != STAR
        or records.shape != (release["rows"],)
        or not len(records)
        or records["oid"][0] == 0
        or not (records["oid"][1:] > records["oid"][:-1]).all()
        or records["class_id"].max() > 2
        or records["flags"].max() > 7
        or records["host"].max() >= len(hosts)
        or len(set(hosts)) != len(hosts)
        or not np.isfinite(records["opt"] + records["draw"]).all()
        or not (records["opt"] > 0).all()
        or not (records["draw"] > 0).all()
        or not np.isfinite(records["tan"]).all()
        or not np.allclose(np.sum(records["ray"] ** 2, axis=1), 1, rtol=0, atol=1.0e-6)
    ):
        raise ValueError("Invalid public viewer table")
    for key, bit in [("rv", 2), ("adopted", 4)]:
        present = (records["flags"] & bit) != 0
        if (
            not np.isfinite(records[key][present]).all()
            or not np.isnan(records[key][~present]).all()
            or (key == "adopted" and not (records[key][present] > 0).all())
        ):
            raise ValueError("Measurement flag disagrees with value")
    return hosts, records, date


def subset(source, out, sample, index, release):
    hosts, stars, date = read(index, release)
    (size,) = struct.unpack("<I", source.read(4))
    meta = json.loads(source.read(size))
    from .candidate_catalogue import SAMPLES, PILOT_HOLD

    if meta["version"] != 1 or meta["model"] != 32 or sample not in SAMPLES + EXTRA_SAMPLES:
        raise ValueError("Invalid public source packet")
    names = {name: i for i, name in enumerate(meta["hosts"])}
    remap = np.array([names.get(name, -1) for name in hosts], dtype=int)
    meta.update(sample=sample, version=2, census=date, record=str(release["record"]))
    header = json.dumps(meta, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    out.write(struct.pack("<I", len(header)) + header)
    # Intersect with current public IDs, observing modes, leading association
    # and discovery provenance, never relying on the ordinal host index.
    oid = stars["oid"].copy()
    while True:
        block = source.read(BASE.itemsize * 65536)
        if not block:
            break
        rows = np.frombuffer(block, dtype=BASE)
        rows = rows[(rows["flags"] & 1) == int(sample in ("high", "new"))]
        if sample.endswith("-rv"):
            rows = rows[(rows["flags"] & 2) != 0]
        hits = np.searchsorted(oid, rows["oid"]).clip(max=len(oid) - 1)
        candidates = stars[hits]
        match = (
            (rows["oid"] == candidates["oid"])
            & (rows["host"] == remap[candidates["host"]])
            & (rows["flags"] == candidates["flags"])
        )
        for held in PILOT_HOLD:
            match &= rows["oid"] != held
        if sample == "high" or sample in EXTRA_SAMPLES:
            match &= candidates["class_id"] == 0
        selected = candidates[match]
        selected["host"] = rows["host"][match]
        out.write(selected.tobytes())


def packet(path, snapshot, sample, index, release):
    import os

    with snapshot.open("rb") as raw:
        stamp = os.fstat(raw.fileno()).st_mtime_ns
        with gzip.GzipFile(fileobj=raw) as source, gzip.open(path, "wb", compresslevel=1) as out:
            subset(source, out, sample, index, release)
    os.utime(path, ns=(stamp, stamp))
