"""Public BSMDID 32 sample for the direct-link edition of the Space Explorer."""
from __future__ import annotations

import csv
import datetime
import fcntl
import gzip
import hashlib
import io
import json
import math
import os
from pathlib import Path
import stat
import struct
import tempfile
import threading
import time

from urllib.request import urlopen

import pymysql
from flask import Response, abort, current_app, jsonify, send_file, request

# Initial public pilot predates the single search provenance used subsequently.
PILOT = (6388423, 6388424, 6388426, 6388427, 6388430, 6388432, 6388636, 6388637, 6388638, 6388639, 6388640, 6388641, 6388642, 6388643, 6388644, 6388645, 6388646, 6388649, 6388650, 6388652, 6388655, 6388657, 6388659, 6388660, 6388661, 6388662)
ORIGIN = "Gaia DR4 BANYAN Sigma candidate search, Dec 2026"
# Two pilot sources lack an explicit Gaia astrometric quality flag.
# Hold them out of both populations until they can be reviewed.
PILOT_HOLD = (6388426, 6388432)
HOUR = 3600
# Little-endian, 32 bytes per star. Numeric IDs, no names or query strings.
STAR = struct.Struct("<I H B B 6f")


def connect_public():
    # Dedicated public account, including in a signed-in browser or a background job.
    from .app import DEFAULT_USERNAME, DEFAULT_PASSWORD, DEFAULT_DBNAME
    if DEFAULT_DBNAME != "mocadb":
        raise RuntimeError("Public catalogue unavailable")
    return pymysql.connect(host="mocadb.ca", port=3306, user=DEFAULT_USERNAME,
                           password=DEFAULT_PASSWORD, database="mocadb", charset="utf8mb4",
                           autocommit=False, connect_timeout=8, read_timeout=180)


def hosts(c):
    c.execute("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY")
    c.execute("SELECT moca_bsmdid FROM moca_banyan_sigma_models WHERE moca_bsmdid=32")
    if c.fetchone() != (32,):
        raise LookupError("Missing public model set")
    c.execute("""SELECT DISTINCT moca_aid FROM data_banyan_sigma_models
        WHERE ignored=0 AND moca_bsmdid=32 AND moca_aid<>'FIELD' ORDER BY moca_aid""")
    return [a for a, in c.fetchall()]


def query(c):
    c.execute("""SELECT b.moca_oid,b.best_ya,
              (COALESCE(o.origin=%s,0) OR o.moca_oid IN %s),
              b.combined_rv_id IS NOT NULL,b.distance_id IS NOT NULL,
              b.x_opt,b.y_opt,b.z_opt,b.u_opt,b.v_opt,b.w_opt
          FROM calc_banyan_sigma b JOIN moca_objects o USING(moca_oid)
          WHERE b.moca_bsmdid=32 AND b.max_observables=1 AND b.ya_prob>=90
            AND b.moca_oid NOT IN %s
            AND b.best_ya IN (SELECT moca_aid FROM data_banyan_sigma_models
                WHERE moca_bsmdid=32 AND ignored=0 AND moca_aid<>'FIELD')""",
          (ORIGIN, PILOT, PILOT_HOLD))


def pack(c, names, out):
    # Never render an inferred radial velocity as a measurement. In the
    # browser, the component parallel to XYZ is removed before drawing a line.
    keys = {name: i for i, name in enumerate(names)}
    if not 0 < len(keys) < 65536:
        raise ValueError("Missing public host list")
    stamp = datetime.datetime.now(datetime.timezone.utc).isoformat()
    header = json.dumps(dict(version=1, model=32, hosts=names, date=stamp),
                        separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    out.write(struct.pack("<I", len(header)) + header)
    seen = set()
    buffer = bytearray()
    for oid, aid, new, rv, dist, *pos in c:
        if aid not in keys or not all(x is not None and math.isfinite(x) for x in pos):
            raise ValueError("Invalid candidate position or host")
        if oid in seen:
            raise ValueError("Ambiguous maximum-observables classification")
        seen.add(oid)
        flags = int(new) | (int(rv) << 1) | (int(dist) << 2)
        buffer.extend(STAR.pack(oid, keys[aid], flags, 0, *pos))
        if len(buffer) >= 262144:
            out.write(buffer)
            buffer.clear()
    out.write(buffer)
    if not seen:
        raise ValueError("No published candidates")
    return len(seen)


def host_revision(names):
    scope = (names, ORIGIN, PILOT, PILOT_HOLD)
    return hashlib.sha256(json.dumps(scope, separators=(",", ":")).encode()).hexdigest()[:24]


def refresh(directory, lock, log, revision):
    """Replace only a complete public snapshot. Single writer across Passenger processes."""
    tmp = directory / "building"
    try:
        with connect_public() as db:
            with db.cursor() as cursor:
                names = hosts(cursor)
                # A model was added or retired while this worker was starting.
                if host_revision(names) != revision:
                    return
            with db.cursor(pymysql.cursors.SSCursor) as cursor:
                query(cursor)
                with gzip.open(tmp, "wb", compresslevel=1) as stream:
                    pack(cursor, names, stream)
        tmp.replace(directory / "points.gz")
        (directory / "failed").unlink(missing_ok=True)
    except Exception as exc:
        log.error("Public candidate build failed (%s)", type(exc).__name__)
        tmp.unlink(missing_ok=True)
        (directory / "failed").touch()
    finally:
        lock.close()


def age(path):
    try:
        return time.time() - path.stat().st_mtime
    except FileNotFoundError:
        return math.inf


# Only the validated v1.0 labels qualify. The contamination estimate alone
# misses the trial, support and recovery requirements in that release.
RELEASE = "https://zenodo.org/records/25459046/files/candidates.csv?download=1"
RELEASE_SHA = "c1793e6d067b503b5c61d02f56801f7b71c04db5ec762704d4e88dd9bd81f4d6"
RELEASE_SIZE = 106786629
SAMPLES = ("high", "new", "previous", "previous-rv")


def read_classes(source):
    """Verify the public snapshot before saving a small, local selection index."""
    with tempfile.TemporaryFile() as f:
        digest = hashlib.sha256()
        while True:
            block = source.read(262144)
            if not block:
                break
            digest.update(block)
            f.write(block)
            if f.tell() > RELEASE_SIZE:
                raise ValueError("Unexpected candidate release size")
        if digest.hexdigest() != RELEASE_SHA:
            raise ValueError("Unexpected candidate release checksum")
        f.seek(0)
        keep = {}
        with io.TextIOWrapper(f, encoding="utf-8", newline="") as text:
            for row in csv.DictReader(text):
                if row["class_id"] == "0":
                    obs = row["observables"]
                    if obs not in ("pm", "pm,rv", "pm,plx", "pm,rv,plx") or not 0 <= float(row["expected_contamination_rate"]) < 20:
                        raise ValueError("Invalid high-confidence label")
                    # Require the same leading association and observable mask.
                    flags = 1 | (2 if "rv" in obs else 0) | (4 if "plx" in obs else 0)
                    keep[int(row["moca_oid"])] = (row["best_ya"], flags)
        return keep


def build_index(path):
    # One fixed, anonymous download per cache, independent of any user request
    # parameters. Never send an object, model or session identifier to Zenodo.
    with urlopen(RELEASE, timeout=40) as source:
        labels = read_classes(source)
    if len(labels) != 19182:
        raise ValueError("Incomplete candidate labels")
    path.write_text(json.dumps(labels, separators=(",", ":")))


def filtered(source, out, sample, labels=None):
    raw_size = source.read(4)
    header = source.read(struct.unpack("<I", raw_size)[0])
    meta = json.loads(header)
    if meta["version"] != 1 or meta["model"] != 32 or sample not in SAMPLES:
        raise ValueError("Unexpected public catalogue")
    meta.update(sample=sample)
    header = json.dumps(meta, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    out.write(struct.pack("<I", len(header)) + header)
    if sample == "high":
        keys = {name: i for i, name in enumerate(meta["hosts"])}
        wanted = {int(oid): (keys.get(name), flags) for oid, (name, flags) in labels.items()}
    while True:
        block = source.read(8192 * STAR.size)
        if not block:
            return
        if len(block) % STAR.size:
            raise ValueError("Truncated candidate catalogue")
        part = bytearray()
        for j in range(0, len(block), STAR.size):
            flags = block[j+6]
            if sample == "high":
                if not flags & 1:
                    continue
                oid, host = struct.unpack_from("<IH", block, j)
                if wanted.get(oid) != (host, flags):
                    continue
            elif sample == "previous-rv":
                if flags & 3 != 2:
                    continue
            elif bool(flags & 1) != (sample == "new"):
                continue
            part.extend(block[j:j+STAR.size])
        out.write(part)


def variant(path, snapshot, sample, index):
    labels = json.loads(index.read_bytes()) if sample == "high" else None
    with snapshot.open("rb") as raw:
        stamp = os.fstat(raw.fileno()).st_mtime_ns
        with gzip.GzipFile(fileobj=raw) as source, gzip.open(path, "wb", compresslevel=1) as out:
            filtered(source, out, sample, labels)
    # The full packet is replaced atomically. Never reuse a subset from a
    # previous generation (including one replaced mid-build).
    os.utime(path, ns=(stamp, stamp))


def cache_directory(name):
    directory = Path(tempfile.gettempdir()) / name
    directory.mkdir(mode=0o700, exist_ok=True)
    st = directory.lstat()
    if st.st_uid != os.geteuid() or not stat.S_ISDIR(st.st_mode) or st.st_mode & 0o077:
        abort(503)
    return directory


def cached_file(path, current, build, *args):
    """Nonblocking cache fill shared by Passenger workers. Fail closed."""
    if current():
        return None
    failed = path.with_suffix(".failed")
    headers = {"Retry-After": "2", "Cache-Control": "no-store"}
    if age(failed) < 60:
        return jsonify(wait=True), 503, headers
    lock = path.with_suffix(".lock").open("a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.close()
    else:
        if current():
            lock.close()
            return None
        log = current_app.logger

        def run():
            tmp = path.with_suffix(".building")
            try:
                build(tmp, *args)
                tmp.replace(path)
                failed.unlink(missing_ok=True)
            except Exception as exc:
                log.error("Public candidate subset failed (%s)", type(exc).__name__)
                tmp.unlink(missing_ok=True)
                failed.touch()
            finally:
                lock.close()

        threading.Thread(target=run, name="public-candidate-subset", daemon=True).start()
    return jsonify(wait=True), 202, headers


def points():
    # A long public query is shared across visitors. The first page can
    # display the model map and poll without holding a Passenger request open.
    # An indexed point references the ordered host list. Invalidate the
    # snapshot on a change in hosts or candidate eligibility, even within the hour.
    with connect_public() as db, db.cursor() as cursor:
        names = hosts(cursor)
    if not names:
        abort(503)
    revision = host_revision(names)
    from . import candidate_census as census
    sample = request.args.get("sample")
    use_census = request.args.get("format") == "2"
    if sample is not None and sample not in SAMPLES + (census.EXTRA_SAMPLES if use_census else ()):
        abort(400)
    directory = cache_directory(f"mocaviz-candidates-v2-{os.geteuid()}-{revision}")
    if request.args.get("format") == "3":
        if sample not in SAMPLES or census.RELEASE:
            abort(400)
        from . import candidate_live
        return candidate_live.points(directory,revision,sample)
    if use_census:
        if not census.RELEASE or not sample:
            abort(503)
        index = directory / ("members-" + census.RELEASE["sha256"] + ".npz")
        pending = cached_file(index, index.is_file, census.download, census.RELEASE)
    else:
        index = directory / ("labels-" + RELEASE_SHA + ".json")
        pending = cached_file(index, index.is_file, build_index) if sample == "high" else None
    path = directory / "points.gz"
    failed = directory / "failed"
    if age(path) > HOUR and age(failed) > 120:
        lock = (directory / "writer.lock").open("a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
        else:
            if age(path) > HOUR:
                threading.Thread(target=refresh, args=(directory,lock,current_app.logger,revision),
                                 name="public-candidate-cache", daemon=True).start()
            else:
                lock.close()
    if age(path) > 2 * HOUR:
        return jsonify(wait=True), (503 if age(failed) < 120 else 202), {"Retry-After": "6", "Cache-Control":"no-store"}
    if pending:
        return pending
    if sample:
        full = path
        tag = census.RELEASE["sha256"] if use_census else (RELEASE_SHA if sample == "high" else "")
        path = directory / (sample + tag + ".gz")

        def current():
            return path.is_file() and path.stat().st_mtime_ns == full.stat().st_mtime_ns

        if use_census:
            pending = cached_file(path, current, census.packet, full, sample, index, census.RELEASE)
        else:
            pending = cached_file(path, current, variant, full, sample, index)
        if pending:
            return pending
    return deliver(path)


def deliver(path):
    if request.accept_encodings["gzip"] > 0:
        res = send_file(path, mimetype="application/octet-stream", conditional=False, etag=False)
        res.headers["Content-Encoding"] = "gzip"
    else:
        with gzip.open(path, "rb") as data:
            res = Response(data.read(), mimetype="application/octet-stream")
    # fetch() exposes inflated bytes, while Content-Length is compressed.
    with path.open("rb") as f:
        f.seek(-4, 2)
        res.headers["X-Catalogue-Bytes"] = str(struct.unpack("<I", f.read(4))[0])
    res.headers.update({"Vary":"Accept-Encoding","Cache-Control":"private, no-store",
                        "X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex"})
    return res
