"""Display current public stars while the new all-members calibration is pending.

Only the published discovery snapshot can supply a class. All other rows carry
the pending sentinel (3), never one of the three scientific classes (0-2).
"""

import csv
import datetime
import gzip
import hashlib
import io
import json
import os
import struct
from itertools import islice
from urllib.request import urlopen

import numpy as np
import pymysql

from . import candidate_catalogue as cat, candidate_projection as projection
from .candidate_census import STAR

PENDING = 3
STARS = """SELECT b.moca_oid,b.best_ya,(COALESCE(o.origin=%s,0) OR o.moca_oid IN %s),
    eq.ra,eq.`dec`,p.pmra_masyr,p.pmdec_masyr,p.pmra_masyr_unc,p.pmdec_masyr_unc,
    d.distance_pc,d.distance_pc_unc,r.radial_velocity_kms,r.radial_velocity_kms_unc
    FROM calc_banyan_sigma b
    JOIN moca_objects o ON o.moca_oid=b.moca_oid
    JOIN data_equatorial_coordinates eq ON eq.moca_oid=b.moca_oid AND eq.id=b.coordinates_id
    JOIN data_proper_motions p ON p.moca_oid=b.moca_oid AND p.id=b.proper_motion_id
    LEFT JOIN data_distances d ON d.moca_oid=b.moca_oid AND d.id=b.distance_id
    LEFT JOIN calc_radial_velocities_combined r ON r.moca_oid=b.moca_oid AND r.id=b.combined_rv_id
    WHERE b.moca_bsmdid=32 AND b.max_observables=1 AND b.ya_prob>=90
    AND b.moca_oid NOT IN %s AND b.best_ya IN
    (SELECT moca_aid FROM data_banyan_sigma_models
     WHERE moca_bsmdid=32 AND ignored=0 AND moca_aid<>'FIELD')"""


def label_index(path):
    """Verify the publicly released bytes and keep just identity, host, mode and class."""
    with urlopen(cat.RELEASE, timeout=60) as source:
        blob = source.read(cat.RELEASE_SIZE + 1)
    if len(blob) != cat.RELEASE_SIZE or hashlib.sha256(blob).hexdigest() != cat.RELEASE_SHA:
        raise ValueError("Unexpected public candidate release")
    labels = {}
    with io.TextIOWrapper(io.BytesIO(blob), encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            oid, kind, mask = int(r["moca_oid"]), int(r["class_id"]), r["observables"]
            if (
                mask not in ("pm,plx", "pm,rv,plx")
                or kind not in (0, 1, 2)
                or oid in labels
                or oid in cat.PILOT_HOLD
            ):
                raise ValueError("Unexpected discovery identity or class")
            if kind < 2 and not 0 <= float(r["expected_contamination_rate"]) < (20, 50)[kind]:
                raise ValueError("Unvalidated strong class")
            labels[oid] = (r["best_ya"], 7 if "rv" in mask else 5, kind)
    if len(labels) != 102091 or sum(v[2] == 0 for v in labels.values()) != 19182:
        raise ValueError("Incomplete candidate calibration")
    path.write_text(json.dumps(labels, separators=(",", ":")))


def header(f, meta):
    raw = json.dumps(meta, separators=(",", ":")).encode()
    raw += b" " * (-len(raw) % 4)
    f.write(struct.pack("<I", len(raw)) + raw)


def build(path, revision):
    # No session, no private login. Read observers, leading hosts, fitted
    # mixtures and selected measurements together in one public transaction.
    with cat.connect_public() as db:
        with db.cursor() as c:
            names = cat.hosts(c)
            if cat.host_revision(names) != revision:
                raise ValueError("Public set 32 changed")
            stamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
            models = projection.components(c, names)
        keys = {name: i for i, name in enumerate(names)}
        seen = set()
        with db.cursor(pymysql.cursors.SSCursor) as c, path.open("wb") as out:
            c.execute(STARS, (cat.ORIGIN, cat.PILOT, cat.PILOT_HOLD))
            header(
                out,
                dict(
                    version=2,
                    model=32,
                    hosts=names,
                    date=stamp,
                    census=stamp,
                    record="live-v1-labels",
                    pending=True,
                ),
            )
            stream = iter(c)
            while True:
                block = list(islice(stream, 8192))
                if not block:
                    break
                for row in block:
                    if row[0] in seen or row[0] in cat.PILOT_HOLD:
                        raise ValueError("Duplicate or held star")
                    seen.add(row[0])
                out.write(projection.project(block, keys, models).tobytes())
            if not seen:
                raise ValueError("No public stars")


def select(block, sample, labels):
    new = sample in ("high", "new")
    selected = block[(block["flags"] & 1) == int(new)]
    if not new:
        if sample == "previous-rv":
            selected = selected[(selected["flags"] & 2) != 0]
        return selected
    for i, k in enumerate(selected["oid"]):
        tag = labels.get(int(k))
        if tag and tag[0] == selected["host"][i] and tag[1] == selected["flags"][i]:
            selected["class_id"][i] = tag[2]
    if sample == "high":
        selected = selected[selected["class_id"] == 0]
    return selected


def variant(path, snapshot, sample, index):
    with snapshot.open("rb") as data, gzip.open(path, "wb", compresslevel=1) as out:
        stamp = os.fstat(data.fileno()).st_mtime_ns
        meta = json.loads(data.read(struct.unpack("<I", data.read(4))[0]))
        if not meta["pending"] or meta["model"] != 32 or sample not in cat.SAMPLES:
            raise ValueError("Invalid live packet")
        labels = {}
        if sample in ("new", "high"):
            keys = {name: i for i, name in enumerate(meta["hosts"])}
            labels = {
                int(oid): (keys.get(a), mask, kind)
                for oid, (a, mask, kind) in json.loads(index.read_bytes()).items()
            }
        header(out, dict(meta, sample=sample))
        while True:
            block = data.read(65536 * STAR.itemsize)
            if not block:
                break
            out.write(select(np.frombuffer(block, dtype=STAR), sample, labels).tobytes())
    os.utime(path, ns=(stamp, stamp))


def points(directory, revision, sample):
    full = directory / "live3.bin"
    # The first request warms one shared packet asynchronously. Refresh without
    # interrupting readers. Do not serve data more than two hours old.
    building = cat.cached_file(full, lambda: cat.age(full) < cat.HOUR, build, revision)
    index = directory / ("classes-" + cat.RELEASE_SHA + ".json")
    pending = cat.cached_file(index, index.is_file, label_index) if sample in ("high", "new") else None
    if building and cat.age(full) > 2 * cat.HOUR:
        return building
    if pending:
        return pending
    path = directory / ("live3-" + sample + "-" + cat.RELEASE_SHA + ".gz")

    def current():
        return path.is_file() and path.stat().st_mtime_ns == full.stat().st_mtime_ns

    wait = cat.cached_file(path, current, variant, full, sample, index)
    return wait if wait else cat.deliver(path)
